import { listVars, pool, varsPath, type Client } from "./gitlab.ts";
import { slot, type Entity, type Item, type ItemResult, type Need, type Variable } from "./types.ts";

const FIELDS = ["value", "env", "mask", "prot", "hidden", "type", "raw", "desc"] as const;
type Slots = Map<string, Variable>;

const same = (a: Variable, b: Variable) => FIELDS.every((f) => (f === "value" && a.hidden && b.hidden) || a[f] === b[f]);
const toSlots = (list: Variable[]): Slots => new Map(list.map((v) => [slot(v), v]));

const NO_SCOPES = "GitLab не сохранил окружение: у групп оно доступно только в Premium и Ultimate.";
const BUSY = "Место занято другой переменной. Сначала примените правку, которая его освобождает.";

const body = (v: Variable) => ({
  value: v.value,
  environment_scope: v.env,
  masked: v.mask,
  protected: v.prot,
  raw: v.raw,
  variable_type: v.type,
  description: v.desc,
});

/** Запись в один проект или группу. После неясного ответа перечитывает GitLab, а не гадает, дошла ли она. */
function writer(c: Client, entity: Entity) {
  const url = varsPath(entity);
  const one = (v: Variable) => `${url}/${encodeURIComponent(v.key)}?filter[environment_scope]=${encodeURIComponent(v.env)}`;
  const read = async () => toSlots(await listVars(c, entity));

  async function attempt(write: () => Promise<unknown>, done: (now: Slots) => boolean) {
    try {
      await write();
    } catch (e: any) {
      // 4xx значит «GitLab отказал, ничего не изменилось»; 404 при удалении может значить «уже удалено»
      if (e.status >= 400 && e.status < 500 && e.status !== 404) throw e;
      const now = await read().catch(() => null);
      if (!now || !done(now)) throw e;
    }
  }

  const remove = (v: Variable) =>
    attempt(
      () => c.call("DELETE", one(v)),
      (now) => !now.has(slot(v)),
    );

  /** Если переменной группы с таким окружением уже нет, GitLab молча изменит другую с тем же ключом. */
  async function present(v: Variable) {
    if (entity.t === "g" && !(await read()).has(slot(v))) throw new Error("Пока вы правили, переменную удалили в GitLab.");
  }

  const update = async (v: Variable) => {
    await present(v);
    await attempt(
      () => c.call("PUT", one(v), body(v)),
      (now) => now.has(slot(v)) && same(now.get(slot(v))!, v),
    );
  };

  /** `known` это то, что было в GitLab до создания: чужое при уборке не трогаем. */
  async function create(v: Variable, known: Slots) {
    let cause: any;
    try {
      const { data } = await c.call("POST", url, { key: v.key, ...body(v), ...(v.hidden && { masked_and_hidden: true }) });
      if (data?.environment_scope === v.env) return void known.set(slot(v), v);
    } catch (e: any) {
      if (e.status >= 400 && e.status < 500) throw e;
      cause = e;
    }
    const now = await read().catch(() => null);
    if (!now) throw new Error(`${cause?.message ?? NO_SCOPES} Неизвестно, создалась ли переменная: проверьте её в GitLab.`);
    const got = now.get(slot(v));
    if (got && same(got, v)) return void known.set(slot(v), v);
    // GitLab без Premium молча отбрасывает окружение у групп: значение ушло бы во все окружения
    const stray = { ...v, env: "*" };
    const found = now.get(slot(stray));
    if (v.env !== "*" && found && !known.has(slot(stray)) && same(found, stray)) {
      await remove(stray)
        .catch(() => remove(stray))
        .catch(() => {
          throw new Error(
            `GitLab сохранил ${v.key} для всех окружений вместо ${v.env}, и убрать её не получилось. Удалите её в GitLab вручную.`,
          );
        });
      throw new Error(NO_SCOPES);
    }
    throw cause ?? new Error(NO_SCOPES);
  }

  /** Признак «скрыта» ставится только при создании, поэтому переменную приходится пересоздать. */
  async function hide(old: Variable, v: Variable, known: Slots) {
    // без Premium группа не примет окружение, и вернуть удалённую было бы нельзя
    if (entity.t === "g" && v.env !== "*")
      throw new Error(
        "Чтобы скрыть переменную группы с отдельным окружением, сначала удалите её и примените, затем создайте скрытую. Значение сохраните заранее.",
      );
    const no = c.blocked();
    if (no) throw no;
    await c.hold(async () => {
      await remove(old);
      known.delete(slot(old));
      try {
        await create(v, known);
      } catch (e: any) {
        const now = await read().catch(() => null);
        if (!now?.has(slot(old)))
          await create(old, known).catch(() => {
            throw new Error(`${e.message} Прежнюю переменную вернуть не удалось. Её значение осталось в черновике: не закрывайте страницу и примените ещё раз.`);
          });
        throw e;
      }
    });
  }

  /** Пустое значение значит «оставить прежнее»: само оно нам неизвестно. */
  async function updateHidden(old: Variable, v: Variable) {
    await present(old);
    if (old.env !== v.env) {
      // сначала только окружение: без Premium GitLab его отбросит, и новое значение ушло бы не туда
      await attempt(
        () => c.call("PUT", one(old), { environment_scope: v.env }),
        (now) => now.has(slot(v)),
      );
      const now = await read();
      if (!now.has(slot(v)) || now.has(slot(old))) throw new Error(NO_SCOPES);
    }
    const { value, environment_scope, ...rest } = body(v);
    await c.call("PUT", one(v), value ? { value, ...rest } : rest);
  }

  return { read, remove, update, create, hide, updateHidden };
}

const parents = (path: string) => {
  const out: string[] = [];
  for (let p = path; p.includes("/");) out.push((p = p.slice(0, p.lastIndexOf("/"))));
  return out;
};

/**
 * Применяет черновик. Общей транзакции в GitLab нет, поэтому правила такие:
 * поверх занятого места не пишем, прежнее удаляем только после записи нового,
 * а если не прошла хоть одна правка, не удаляем ничего.
 */
export async function apply(c: Client, entities: Entity[], items: Item[]) {
  const byPath = new Map(entities.map((e) => [e.path, e]));
  const results: (ItemResult | undefined)[] = items.map(() => undefined);
  const at = (i: number) => (items[i].after ?? items[i].before)!;
  const kind = (i: number) => byPath.get(at(i).e)?.t;
  const fail = (i: number, error: string) => (results[i] = { ok: false, error });
  const guard = async (i: number, run: () => Promise<unknown>) => {
    try {
      await run();
      return true;
    } catch (e: any) {
      fail(i, e.message);
      return false;
    }
  };
  /** Скрытые значения, записанные прямо сейчас: прочитать их обратно нельзя. */
  const written = new Map<string, string>();
  const place = (v: Variable) => v.e + "\n" + slot(v);
  const all = items.map((_, i) => i);
  const touched = new Set(items.map((_, i) => at(i).e));

  const creates = (i: number) => {
    const { before, after } = items[i];
    return !!after && (!before || (!before.hidden && slot(before) !== slot(after)));
  };
  const writers = new Map<string, number[]>();
  for (const i of all) {
    const { before, after } = items[i];
    if (after && (creates(i) || before?.value !== after.value))
      writers.set(after.value, [...(writers.get(after.value) ?? []), i]);
  }
  /**
   * Правки, которые записывают в другое место значение, стираемое правкой `i` (например, KEY в KEY_OLD).
   * Короткие значения вроде true часто совпадают случайно, поэтому их не связываем.
   */
  const savers = (i: number) => {
    const { before, after } = items[i];
    if (!before || before.value.length < 8 || after?.value === before.value) return [];
    return (writers.get(before.value) ?? []).filter((k) => k !== i);
  };
  const unsaved = (i: number) => savers(i).filter((k) => !written.has(place(items[k].after!)));
  /** Значения меняются местами по кругу: первая же запись стёрла бы одно из них. */
  const circular = (start: number) => {
    const seen = new Set<number>();
    const todo = [...savers(start)];
    for (let k = todo.pop(); k !== undefined; k = todo.pop()) {
      if (k === start) return true;
      if (!seen.has(k)) {
        seen.add(k);
        todo.push(...savers(k));
      }
    }
    return false;
  };

  /** Один проход. Правки, чьё место ещё не освободилось, ждут следующего. */
  async function round(ids: number[]): Promise<number[]> {
    const waiting: number[] = [];
    const jobs: { i: number; w: ReturnType<typeof writer>; fresh: Slots }[] = [];
    const places = new Map<string, number[]>();
    for (const i of ids) places.set(at(i).e, [...(places.get(at(i).e) ?? []), i]);

    await pool([...places], 8, async ([path, own]) => {
      const entity = byPath.get(path);
      if (!entity?.edit) return own.forEach((i) => fail(i, "Нет прав на изменение этого места."));
      const w = writer(c, entity);
      let fresh: Slots;
      try {
        fresh = await w.read();
      } catch (e: any) {
        return own.forEach((i) => fail(i, e.message));
      }
      // места, которые освободит другая правка из черновика
      const leaving = new Map(
        own.flatMap((i) => {
          const { before, after } = items[i];
          return before && (!after || slot(after) !== slot(before)) ? [[slot(before), i] as const] : [];
        }),
      );
      /** Правки ждут друг друга по кругу: такой обмен без потери значения за один раз не сделать. */
      const swaps = (i: number) => {
        let next = leaving.get(slot(items[i].after!));
        for (let n = 0; next !== undefined && next !== i && n < own.length; n++)
          next = items[next].after ? leaving.get(slot(items[next].after!)) : undefined;
        return next === i;
      };
      for (const i of own) {
        const { before, after } = items[i];
        const now = before && fresh.get(slot(before));
        if (before && !now) {
          if (after) fail(i, "Пока вы правили, переменную удалили в GitLab.");
          else results[i] = { ok: true };
        } else if (before && now && !same(before, now))
          fail(
            i,
            "Пока вы правили, переменную изменили в GitLab. Сейчас показано новое исходное значение, проверьте и примените ещё раз.",
          );
        else if (after && before?.hidden && before.key !== after.key) fail(i, "Скрытую переменную нельзя переименовать.");
        else if (after && fresh.has(slot(after)) && !(before && slot(before) === slot(after))) {
          const busy = items.some((x) => x.before?.e === path && slot(x.before) === slot(after));
          if (!leaving.has(slot(after))) fail(i, busy ? BUSY : "Такая переменная с этим окружением уже появилась в GitLab.");
          else if (swaps(i)) fail(i, "Переменные меняются местами. Сделайте перенос в два шага.");
          else waiting.push(i);
        } else jobs.push({ i, w, fresh });
      }
    });

    const byPlace = (t: "g" | "p", list: typeof jobs) => {
      const m = new Map<string, typeof jobs>();
      for (const j of list) if (kind(j.i) === t) m.set(at(j.i).e, [...(m.get(at(j.i).e) ?? []), j]);
      return [...m.values()];
    };
    const removals: typeof jobs = [];
    // пока не все новые значения записаны, удаляем только то, что освобождает им место
    const queue = [...waiting];
    const postponed = (i: number) => {
      // переезжающая копия того же значения цела, пока не записана на новое место: ждать её незачем
      if (unsaved(i).some((k) => !results[k] && items[k].before?.value !== items[i].before!.value)) return true;
      const gone = items[i].before!;
      const frees = queue.some((q) => items[q].after!.e === gone.e && slot(items[q].after!) === slot(gone));
      const copied = queue.some((q) => !items[q].before && items[q].after!.value === gone.value);
      return queue.length > 0 && (!frees || copied);
    };
    const write = async (list: typeof jobs) => {
      for (const j of list) {
        const { before, after } = items[j.i];
        const pending = after ? unsaved(j.i) : [];
        if (pending.some((k) => results[k])) {
          fail(j.i, "Не изменено: прежнее значение не удалось сохранить на новом месте.");
          continue;
        }
        if (pending.length) {
          waiting.push(j.i);
          continue;
        }
        const moves = !!before && !!after && !before.hidden && slot(before) !== slot(after);
        if (after) {
          const ok = await guard(j.i, () =>
            before?.hidden
              ? j.w.updateHidden(before, after)
              : !before || moves
                ? j.w.create(after, j.fresh)
                : after.hidden
                  ? j.w.hide(before, after, j.fresh)
                  : j.w.update(after),
          );
          if (!ok) continue;
          written.set(place(after), after.value);
        }
        if (moves || (!after && !postponed(j.i))) removals.push(j);
        else if (!after) waiting.push(j.i);
        else results[j.i] = { ok: true };
      }
    };
    // сначала всё новое, потом правки, которые стирают прежнее значение
    for (const first of [true, false])
      for (const t of ["g", "p"] as const)
        await pool(
          byPlace(
            t,
            jobs.filter((j) => creates(j.i) === first),
          ),
          4,
          write,
        );

    const erase = async (list: typeof jobs) => {
      for (const j of list) {
        // прочитать `results` нужно прямо перед удалением: отказ мог случиться только что
        if (results.some((r) => r?.ok === false)) {
          fail(j.i, "Не удалено: другая правка не прошла, поэтому прежние значения оставлены.");
          continue;
        }
        if (await guard(j.i, () => j.w.remove(items[j.i].before!))) results[j.i] = { ok: true };
      }
    };
    await pool(byPlace("g", removals), 4, erase);
    await checkNeeds(removals.map((j) => j.i));
    // общую копию убираем раньше копий для окружений: при обрыве у окружения останется его значение
    const allowed = removals
      .filter((j) => !results[j.i])
      .sort((a, b) => Number(at(b.i).env === "*") - Number(at(a.i).env === "*"));
    const refused = results.some((r) => r?.ok === false);
    if (refused) allowed.forEach((j) => fail(j.i, "Не удалено: другая правка не прошла, поэтому прежние значения оставлены."));
    else await pool(byPlace("p", allowed), 4, erase);
    return waiting;
  }

  /** Копию в проекте удаляем, только если проект прямо сейчас получит из групп ровно то, что видел пользователь. */
  async function checkNeeds(ids: number[]) {
    const list = ids.filter((i) => items[i].need && !results[i]);
    const chain = (i: number) => {
      const up = parents(at(i).e);
      const top = Math.max(-1, ...items[i].need!.map((n) => up.indexOf(n.e)));
      return up.slice(0, top + 1);
    };
    const now = new Map<string, Variable[]>();
    await pool([...new Set(list.flatMap((i) => [at(i).e, ...chain(i)]))], 8, async (path) => {
      const e = byPath.get(path);
      if (e?.edit)
        await listVars(c, e).then(
          (l) => now.set(path, l),
          () => {},
        );
    });
    const fits = (v: Variable, n: Need) =>
      v.prot === n.prot &&
      v.type === n.type &&
      v.raw === n.raw &&
      v.hidden === n.hidden &&
      (v.hidden ? !n.value || written.get(place(v)) === n.value : v.value === n.value);
    for (const i of list) {
      const groups = chain(i);
      const need = items[i].need!;
      const have = groups.flatMap((g) => now.get(g)?.filter((v) => v.key === at(i).key) ?? []);
      const ok =
        groups.length > 0 &&
        groups.every((g) => now.has(g)) &&
        have.length === need.length &&
        have.every((v) => need.some((n) => n.e === v.e && slot(n) === slot(v) && fits(v, n)));
      if (!ok)
        fail(
          i,
          "Не удалено: общая переменная в группах сейчас не такая, какой была при подготовке. Если она верна, нажмите «Вернуть» и удалите копию отдельно.",
        );
    }
    // оставшаяся в проекте копия перекрыла бы группу, поэтому копии одного ключа удаляем только все вместе
    const group = (i: number) => at(i).e + "\n" + at(i).key;
    const partial = new Set(
      list
        .filter((i) => {
          const gone = list.filter((k) => !results[k] && group(k) === group(i)).map((k) => slot(at(k)));
          return !now.get(at(i).e) || now.get(at(i).e)!.some((v) => v.key === at(i).key && !gone.includes(slot(v)));
        })
        .map(group),
    );
    for (const i of list)
      if (!results[i] && partial.has(group(i)))
        fail(i, "Не удалено: в проекте остаётся другая копия этой переменной, и она перекрыла бы общую.");
  }

  // копии, которые заменяет общая переменная, удаляются последними, когда группы уже в итоговом виде
  all
    .filter((i) => items[i].after && circular(i))
    .forEach((i) => fail(i, "Значения меняются местами. Сделайте это в два шага, чтобы ни одно не потерялось."));
  for (let left of [all.filter((i) => !items[i].need && !results[i]), all.filter((i) => items[i].need)]) {
    while (left.length) {
      const next = await round(left);
      if (next.length === left.length) {
        next.forEach((i) => fail(i, items[i].after ? BUSY : "Не удалено: новые значения ещё не записаны."));
        break;
      }
      left = next;
    }
  }

  // показываем то, что реально оказалось в GitLab
  const fresh: Record<string, Variable[]> = {};
  await pool([...touched], 8, async (path) => {
    const e = byPath.get(path);
    const list = e?.edit && (await listVars(c, e).catch(() => null));
    if (list) fresh[path] = list;
  });
  return { results: results.map((r) => r ?? { ok: false, error: "Правка не выполнена." }), fresh };
}
