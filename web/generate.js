/** Генератор значений: отдельный раздел и та же панель внутри формы переменной. */
import { locale, t } from "./i18n.js";

const LOWER = "abcdefghijklmnopqrstuvwxyz",
  UPPER = LOWER.toUpperCase(),
  DIGITS = "0123456789",
  HEX = "0123456789abcdef",
  ALNUM = UPPER + LOWER + DIGITS,
  CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ",
  ALIKE = /[0O1lI]/g;
/** `ci` проходит маскировку GitLab даже при включённой подстановке $ */
const SYMBOLS = { no: "", url: "-_.~", ci: "-_.~+=:@/", all: "!#$%&()*+,-./:;<=>?@[]^_{|}~" };

const bytes = (n) => crypto.getRandomValues(new Uint8Array(n));
/** Равномерное целое от 0 до n - 1, n не больше 2^32 */
export function below(n) {
  const top = 2 ** 32 - (2 ** 32 % n),
    a = new Uint32Array(1);
  do crypto.getRandomValues(a);
  while (a[0] >= top);
  return a[0] % n;
}
const pick = (s) => s[below(s.length)];
const many = (s, n) => Array.from({ length: n }, () => pick(s)).join("");
const bin = (a) => Array.from(a, (x) => String.fromCharCode(x)).join("");
const b64 = (a) => btoa(bin(a));
const b64url = (a) => b64(a).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const hex = (a) => Array.from(a, (x) => x.toString(16).padStart(2, "0")).join("");
const utf8 = (s) => new TextEncoder().encode(s);
const b64text = (s) => b64(utf8(s));

const classes = (o) =>
  [o.lower && LOWER, o.upper && UPPER, o.digits && DIGITS, SYMBOLS[o.symbols]]
    .filter(Boolean)
    .map((s) => (o.alike ? s.replace(ALIKE, "") : s));

function password(o) {
  const sets = classes(o);
  if (!sets.length) throw Error(t("Выберите хотя бы один набор символов.", "Select at least one character set."));
  // целиком заново, пока не встретятся все наборы: так символы остаются равновероятными
  for (;;) {
    const v = many(sets.join(""), o.len);
    if (sets.every((s) => [...v].some((c) => s.includes(c)))) return v;
  }
}

const stamp = () => Date.now().toString(16).padStart(12, "0");
function uuid({ ver, dash, upper }) {
  const a = bytes(16);
  if (ver == "7")
    stamp()
      .match(/../g)
      .forEach((x, i) => (a[i] = parseInt(x, 16)));
  a[6] = (a[6] & 15) | (ver << 4);
  a[8] = (a[8] & 63) | 128;
  let v = hex(a);
  if (dash) v = v.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
  return upper ? v.toUpperCase() : v;
}
function ulid() {
  let ms = Date.now(),
    head = "";
  for (let i = 0; i < 10; i++) {
    head = CROCKFORD[ms % 32] + head;
    ms = Math.floor(ms / 32);
  }
  return head + many(CROCKFORD, 16);
}

const MARKS = { A: UPPER, a: LOWER, 9: DIGITS, "*": ALNUM, "#": HEX };
/** Шаблон в виде списка: набор символов или готовый символ */
const template = (s) =>
  [...s.matchAll(/\\([\s\S])|([\s\S])/gu)].map(([, plain, c]) =>
    plain === undefined && MARKS[c] ? { set: MARKS[c] } : { c: plain ?? c },
  );
const letters = (s) => [...new Set(s)];

const pem = (name, a) =>
  `-----BEGIN ${name}-----\n${b64(a)
    .match(/.{1,64}/g)
    .join("\n")}\n-----END ${name}-----\n`;
/** Открытый ключ показываем как есть, а в переменную оба кладём в выбранном виде */
const pair = (o, priv, pub) =>
  [
    ["PRIVATE_KEY", t("Закрытый ключ", "Private key"), priv],
    ["PUBLIC_KEY", t("Открытый ключ", "Public key"), pub],
  ].map(([suffix, label, value], i) => {
    const line = o.form == "b64" ? b64text(value) : value;
    return { suffix: suffix + (o.form == "b64" ? "_BASE64" : ""), label, value: i ? value : line, store: line };
  });

async function keyPair(alg) {
  let k;
  try {
    k = await crypto.subtle.generateKey(alg, true, ["sign", "verify"]);
  } catch {
    throw Error(
      t(
        "Этот браузер не умеет создавать такие ключи. Обновите его или выберите другой тип.",
        "This browser cannot create keys of this type. Update it or choose another type.",
      ),
    );
  }
  const out = async (form, key) => new Uint8Array(await crypto.subtle.exportKey(form, key));
  return { priv: await out("pkcs8", k.privateKey), pub: await out("spki", k.publicKey) };
}
const ALG = {
  rsa2048: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", publicExponent: new Uint8Array([1, 0, 1]), modulusLength: 2048 },
  rsa4096: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", publicExponent: new Uint8Array([1, 0, 1]), modulusLength: 4096 },
  p256: { name: "ECDSA", namedCurve: "P-256" },
  p384: { name: "ECDSA", namedCurve: "P-384" },
  ed: { name: "Ed25519" },
};

const u32 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const str = (x) => {
  const a = typeof x == "string" ? utf8(x) : x;
  return [...u32(a.length), ...a];
};
/** Файл openssh-key-v1 без пароля */
async function ssh(o) {
  const k = await keyPair(ALG.ed),
    // у Ed25519 сам ключ занимает последние 32 байта и в PKCS#8, и в SPKI
    seed = k.priv.slice(-32),
    pub = k.pub.slice(-32),
    note = o.note.trim(),
    blob = [...str("ssh-ed25519"), ...str(pub)],
    check = bytes(4),
    body = [...check, ...check, ...blob, ...str([...seed, ...pub]), ...str(note)];
  for (let i = 1; body.length % 8; i++) body.push(i);
  const file = [...utf8("openssh-key-v1\0"), ...str("none"), ...str("none"), ...str(""), ...u32(1), ...str(blob), ...str(body)];
  return pair(o, pem("OPENSSH PRIVATE KEY", file), `ssh-ed25519 ${b64(blob)}${note ? " " + note : ""}\n`);
}

const num = (id, label, def, min, max, quick) => ({ id, label, type: "number", def, min, max, quick }),
  sel = (id, label, def, options) => ({ id, label, type: "select", def, options }),
  yes = (id, label, def) => ({ id, label, type: "checkbox", def }),
  text = (id, label, def, hint = "") => ({ id, label, type: "text", def, hint });
const size = () => num("len", t("Случайных байтов", "Random bytes"), 32, 6, 512, [16, 24, 32, 48, 64]);
const form = sel("form", t("Вид в переменной", "Format in the variable"), "b64", [
  ["b64", t("Одна строка Base64, можно маскировать", "One line of Base64, can be masked")],
  ["raw", t("Как есть, несколько строк", "As is, several lines")],
]);

/**
 * `make` возвращает строку или список частей `{suffix, label, value, store}`; `bits` это стойкость.
 * `manual`: создаётся по кнопке, одно за раз.
 */
export const KINDS = [
  {
    id: "pw",
    group: t("Пароли", "Passwords"),
    title: t("Пароль", "Password"),
    hint: t("Каждый выбранный набор встретится хотя бы раз.", "Each selected set appears at least once."),
    opts: [
      num("len", t("Длина", "Length"), 32, 8, 512, [16, 24, 32, 64]),
      yes("lower", t("Строчные a–z", "Lowercase a–z"), true),
      yes("upper", t("Заглавные A–Z", "Uppercase A–Z"), true),
      yes("digits", t("Цифры 0–9", "Digits 0–9"), true),
      sel("symbols", t("Спецсимволы", "Symbols"), "no", [
        ["no", t("Без них", "None")],
        ["url", t("Для адресов: ", "Safe in URLs: ") + SYMBOLS.url],
        ["ci", t("Безопасные для GitLab: ", "Safe for GitLab: ") + SYMBOLS.ci],
        ["all", t("Все", "All")],
      ]),
      yes("alike", t("Без похожих: 0 O 1 l I", "No lookalikes: 0 O 1 l I"), true),
    ],
    make: password,
    bits: (o) => o.len * Math.log2(classes(o).join("").length || 1),
  },
  {
    id: "say",
    group: t("Пароли", "Passwords"),
    title: t("Легко прочитать вслух", "Easy to read aloud"),
    hint: t(
      "Слоги вместо случайных букв: удобно диктовать и вводить руками.",
      "Syllables instead of random letters: easy to dictate and type by hand.",
    ),
    opts: [
      num("len", t("Групп по 3 слога", "Groups of 3 syllables"), 5, 2, 20, [4, 5, 6]),
      sel("sep", t("Между группами", "Between groups"), "-", [
        ["-", t("Дефис", "Hyphen")],
        [".", t("Точка", "Period")],
        ["_", t("Подчёркивание", "Underscore")],
        ["", t("Ничего", "Nothing")],
      ]),
      yes("cap", t("Группы с заглавной буквы", "Capitalize each group"), false),
      yes("digits", t("Добавить две цифры в конец", "Add two digits at the end"), false),
    ],
    make: (o) =>
      Array.from({ length: o.len }, () => {
        const w = Array.from({ length: 3 }, () => pick("bdfghjklmnprstvz") + pick("aeiou")).join("");
        return o.cap ? w[0].toUpperCase() + w.slice(1) : w;
      }).join(o.sep) + (o.digits ? o.sep + many(DIGITS, 2) : ""),
    bits: (o) => o.len * 3 * Math.log2(80) + (o.digits ? Math.log2(100) : 0),
  },
  {
    id: "pin",
    group: t("Пароли", "Passwords"),
    title: t("Код из цифр", "Numeric code"),
    hint: t("GitLab маскирует значения от 8 символов.", "GitLab masks values of 8 characters or more."),
    opts: [num("len", t("Длина", "Length"), 8, 4, 64, [4, 6, 8, 12])],
    make: (o) => many(DIGITS, o.len),
    bits: (o) => o.len * Math.log2(10),
  },
  {
    id: "token",
    group: t("Ключи и токены", "Keys and tokens"),
    title: t("Токен с префиксом", "Token with a prefix"),
    hint: t("По префиксу видно, от чего токен.", "The prefix shows what the token is for."),
    opts: [
      text("prefix", t("Префикс", "Prefix"), "tok_"),
      num("len", t("Случайных символов", "Random characters"), 40, 8, 512, [24, 32, 40, 64]),
    ],
    make: (o) => o.prefix + many(ALNUM, o.len),
    bits: (o) => o.len * Math.log2(62),
  },
  {
    id: "b64",
    group: t("Ключи и токены", "Keys and tokens"),
    title: "Base64",
    hint: t(
      "32 байта подходят для AES-256 и JWT HS256, 64 байта для HS512.",
      "32 bytes suit AES-256 and JWT HS256, 64 bytes suit HS512.",
    ),
    opts: [
      size(),
      sel("abc", t("Вид", "Format"), "std", [
        ["std", t("Обычный, с + / =", "Standard, with + / =")],
        ["url", t("Для адресов, с - _", "URL-safe, with - _")],
      ]),
    ],
    make: (o) => (o.abc == "url" ? b64url : b64)(bytes(o.len)),
    bits: (o) => o.len * 8,
  },
  {
    id: "hex",
    group: t("Ключи и токены", "Keys and tokens"),
    title: "Hex",
    hint: t("Символов получится вдвое больше, чем байтов.", "The result has twice as many characters as bytes."),
    opts: [size(), yes("upper", t("Заглавные буквы", "Uppercase"), false)],
    make: (o) => (o.upper ? hex(bytes(o.len)).toUpperCase() : hex(bytes(o.len))),
    bits: (o) => o.len * 8,
  },
  {
    id: "ssh",
    group: t("Ключи и токены", "Keys and tokens"),
    title: t("Ключ SSH", "SSH key"),
    hint: t(
      "Ed25519 без пароля. Открытый ключ добавьте на сервер или в Deploy keys, закрытый сохраните в переменную.",
      "Ed25519 without a passphrase. Add the public key to the server or to Deploy keys, save the private key to a variable.",
    ),
    opts: [text("note", t("Комментарий", "Comment"), "gitlab-ci"), form],
    make: ssh,
    base: "SSH",
    manual: true,
  },
  {
    id: "pem",
    group: t("Ключи и токены", "Keys and tokens"),
    title: t("Пара ключей PEM", "PEM key pair"),
    hint: t(
      "Для подписи JWT и других подписей: закрытый ключ PKCS#8 и открытый SPKI.",
      "For signing JWTs and other data: a PKCS#8 private key and an SPKI public key.",
    ),
    opts: [
      sel("alg", t("Тип", "Type"), "rsa2048", [
        ["rsa2048", "RSA 2048 (RS256)"],
        ["rsa4096", "RSA 4096 (RS256)"],
        ["p256", "ECDSA P-256 (ES256)"],
        ["p384", "ECDSA P-384 (ES384)"],
        ["ed", "Ed25519 (EdDSA)"],
      ]),
      form,
    ],
    make: async (o) => {
      const k = await keyPair(ALG[o.alg]);
      return pair(o, pem("PRIVATE KEY", k.priv), pem("PUBLIC KEY", k.pub));
    },
    base: "JWT",
    manual: true,
  },
  {
    id: "cert",
    group: t("Ключи и токены", "Keys and tokens"),
    title: t("Сертификат PFX и пароль", "PFX certificate and password"),
    hint: t(
      "Сертификат самоподписанный. Браузеры и клиенты не доверяют ему, пока вы не добавите его в доверенные.",
      "The certificate is self-signed. Browsers and clients do not trust it until you add it to the trusted ones.",
    ),
    opts: [
      text("cn", t("На какое имя (CN)", "Issued to (CN)"), "", "orders.acme.test"),
      text("dns", t("Другие DNS-имена", "Other DNS names"), "", t("Через запятую, необязательно", "Comma-separated, optional")),
      num("days", t("Срок, дней", "Valid for, days"), 365, 1, 3650, [90, 365, 730]),
      sel("key", t("Ключ", "Key"), "2048", [
        ["2048", "RSA 2048"],
        ["4096", "RSA 4096"],
        ["ec", "ECDSA P-256"],
      ]),
    ],
    make: async (o, api) => {
      const cn = o.cn.trim();
      if (!cn) throw Error(t("Укажите, на какое имя выпустить сертификат.", "Enter the name to issue the certificate to."));
      const c = await api("/api/cert", { cn, dns: o.dns.split(/[\s,;]+/).filter(Boolean), days: o.days, key: o.key }),
        name = cn.slice(0, 200),
        until = new Date(c.notAfter).toLocaleDateString(locale);
      return Object.assign(
        [
          { suffix: "PFX_BASE64", label: t("Файл PFX в Base64", "PFX file in Base64"), value: c.pfx, store: c.pfx },
          { suffix: "PASSWORD", label: t("Пароль", "Password"), value: c.password, store: c.password },
        ],
        { desc: t(`Сертификат ${name}, действует до ${until}`, `Certificate ${name}, valid until ${until}`) },
      );
    },
    base: "CERT",
    manual: true,
  },
  {
    id: "uuid",
    group: t("Идентификаторы", "Identifiers"),
    title: "UUID",
    hint: t(
      "Версия 7 начинается со времени, поэтому такие UUID идут по порядку создания.",
      "Version 7 starts with the time, so these UUIDs sort in creation order.",
    ),
    opts: [
      sel("ver", t("Версия", "Version"), "4", [
        ["4", t("4, случайный", "4, random")],
        ["7", t("7, по времени", "7, time-based")],
      ]),
      yes("dash", t("С дефисами", "With hyphens"), true),
      yes("upper", t("Заглавные буквы", "Uppercase"), false),
    ],
    make: uuid,
  },
  {
    id: "ulid",
    group: t("Идентификаторы", "Identifiers"),
    title: "ULID",
    hint: t("26 символов, идут по порядку создания.", "26 characters, sort in creation order."),
    opts: [],
    make: ulid,
  },
  {
    id: "nano",
    group: t("Идентификаторы", "Identifiers"),
    title: "Nano ID",
    hint: t("Короткий идентификатор, который можно вставлять в адреса.", "A short identifier that is safe to use in URLs."),
    opts: [num("len", t("Длина", "Length"), 21, 6, 128, [10, 21, 32])],
    make: (o) => many(ALNUM + "-_", o.len),
  },
  {
    id: "mask",
    group: t("Своё", "Custom"),
    title: t("По шаблону", "From a template"),
    hint: t(
      "A заглавная буква, a строчная, 9 цифра, * буква или цифра, # цифра или a–f. Остальное остаётся как есть, \\ перед символом тоже оставляет его.",
      "A is an uppercase letter, a is lowercase, 9 is a digit, * is a letter or digit, # is a digit or a–f. Everything else stays as is, and so does any character after \\.",
    ),
    opts: [text("tpl", t("Шаблон", "Template"), "****-****-****-****")],
    make: (o) => {
      const parts = template(o.tpl);
      if (!parts.some((x) => x.set))
        throw Error(
          t(
            "В шаблоне нет ни одного случайного символа.",
            "The template has no random characters. Add at least one: A, a, 9, * or #.",
          ),
        );
      return parts.map((x) => (x.set ? pick(x.set) : x.c)).join("");
    },
    bits: (o) => template(o.tpl).reduce((n, x) => n + (x.set ? Math.log2(x.set.length) : 0), 0),
  },
  {
    id: "abc",
    group: t("Своё", "Custom"),
    title: t("Из своих символов", "From your own characters"),
    hint: t("Повторы в наборе не учитываются.", "Repeated characters in the set are ignored."),
    opts: [
      text("chars", t("Символы", "Characters"), "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"),
      num("len", t("Длина", "Length"), 24, 1, 512, [16, 24, 32]),
    ],
    make: (o) => {
      const s = letters(o.chars);
      if (s.length < 2) throw Error(t("Нужно хотя бы два разных символа.", "Enter at least two different characters."));
      return many(s, o.len);
    },
    bits: (o) => o.len * Math.log2(letters(o.chars).length || 1),
  },
  {
    id: "num",
    group: t("Своё", "Custom"),
    title: t("Число", "Number"),
    hint: t(
      "Обе границы включены. Для порта подойдёт от 20000 до 60000.",
      "Both limits are included. For a port, use 20000 to 60000.",
    ),
    opts: [num("min", t("От", "From"), 1, 0, 1e9), num("max", t("До", "To"), 1000, 0, 1e9)],
    make: (o) => {
      if (o.min > o.max) throw Error(t("«От» больше, чем «До».", "“From” is greater than “To”. Swap them."));
      return String(o.min + below(o.max - o.min + 1));
    },
  },
];
const byId = new Map(KINDS.map((k) => [k.id, k]));
const COUNTS = [1, 5, 10, 20];

/** Приводит сохранённые или введённые настройки к допустимым */
export function settings(kind, raw = {}) {
  return Object.fromEntries(
    kind.opts.map((f) => {
      const x = raw?.[f.id];
      if (f.type == "number") {
        const n = x === "" || x == null ? NaN : Math.round(Number(x));
        return [f.id, Number.isFinite(n) ? Math.min(f.max, Math.max(f.min, n)) : f.def];
      }
      if (f.type == "select") return [f.id, f.options.some(([v]) => v === x) ? x : f.def];
      return [f.id, typeof x === typeof f.def ? x : f.def];
    }),
  );
}
export const strength = (bits) => {
  const n = Math.floor(bits),
    enough =
      bits < 60
        ? t("для секрета мало", "too weak for a secret")
        : bits < 100
          ? t("достаточно для пароля", "enough for a password")
          : t("с запасом", "more than enough");
  return t(`Стойкость около ${n} бит: ${enough}`, `Strength about ${n} bits: ${enough}`);
};

const STORE = "generator";
export function makeGenerate({ esc, opt, api }) {
  let conf = {},
    version = 0;
  try {
    conf = JSON.parse(localStorage[STORE] || "{}") || {};
  } catch {}
  const save = () => {
    version++;
    try {
      localStorage[STORE] = JSON.stringify(conf);
    } catch {}
  };

  /**
   * `compact`: панель в форме, одно значение. `single`: только виды с одним значением.
   * `base()` это начало имени для пары переменных, `use(parts, kind)` забирает результат.
   */
  function mount(root, { compact = false, single = false, kind = "", base = () => "", use }) {
    const kinds = KINDS.filter((k) => !single || !k.manual),
      groups = [...Map.groupBy(kinds, (k) => k.group)];
    let k = kinds.find((x) => x.id == (kind || conf.kind)) || kinds[0],
      items = [],
      run = 0,
      seen = version;
    const q = (s) => root.querySelector(s),
      values = () => settings(k, conf[k.id]),
      amount = () => (compact || k.manual ? 1 : COUNTS.includes(conf.count) ? conf.count : 5);

    const field = (f, v) => {
      const id = `${compact ? "p" : "g"}-${f.id}`,
        at = `id="${id}" data-o="${f.id}"`;
      const input =
        f.type == "select"
          ? `<select ${at}>${opt(f.options, v)}</select>`
          : f.type == "checkbox"
            ? `<input type="checkbox" ${at} ${v ? "checked" : ""}>`
            : f.type == "number"
              ? `<div class="gq"><input type="number" ${at} min="${f.min}" max="${f.max}" value="${v}">${(f.quick || []).map((n) => `<button type="button" data-q="${n}" data-to="${f.id}">${n}</button>`).join("")}</div>`
              : `<input type="text" ${at} class="key" value="${esc(v)}" placeholder="${esc(f.hint)}" autocomplete="off" spellcheck="false">`;
      return `<label for="${id}">${esc(f.label)}</label>${input}`;
    };
    function draw() {
      seen = version;
      const v = values(),
        list = compact
          ? `<div class="f"><label for="p-kind">${t("Что создать", "What to create")}</label><select id="p-kind" data-kind="1">${groups
              .map(
                ([g, ks]) =>
                  `<optgroup label="${esc(g)}">${opt(
                    ks.map((x) => [x.id, x.title]),
                    k.id,
                  )}</optgroup>`,
              )
              .join("")}</select></div>`
          : `<nav class="gl" aria-label="${t("Что создать", "What to create")}">${groups.map(([g, ks]) => `<h2>${esc(g)}</h2>${ks.map((x) => `<button type="button" class="nav" data-kd="${x.id}" aria-current="${x === k}"><span>${esc(x.title)}</span></button>`).join("")}`).join("")}</nav>`;
      root.innerHTML = `${list}<div class="gm">${compact ? "" : `<h2>${esc(k.title)}</h2>`}<p class="hint">${esc(k.hint)}</p><div class="f">${k.opts.map((f) => field(f, v[f.id])).join("")}${
        compact || k.manual
          ? ""
          : `<label for="g-count">${t("Сколько вариантов", "How many options")}</label><select id="g-count" data-count="1">${opt(
              COUNTS.map((n) => [n, n]),
              amount(),
            )}</select>`
      }</div><p class="warn" data-err role="alert"></p><div data-out></div><div class="ga"><button type="button" class="${k.manual || !compact ? "pri" : ""}" data-again>${k.manual ? t("Создать", "Create") : compact ? t("Другое", "Another one") : t("Другие варианты", "More options")}</button>${amount() > 1 ? `<button type="button" data-all1>${t("Скопировать все", "Copy all")}</button>` : ""}${compact ? `<button type="button" class="pri" data-use="0" hidden>${t("Подставить", "Use")}</button>` : ""}<span class="dim gs"></span></div></div>`;
      items = [];
      if (k.manual) out();
      else again();
    }
    const line = (value, c, i, j) =>
      `<code class="key">${esc(value)}</code><button type="button" data-copy="${i}" data-part="${j}">${t("Скопировать", "Copy")}</button>${c}`;
    function out() {
      const o = values(),
        name = base().trim() || k.base;
      q("[data-out]").innerHTML = items.length
        ? `<div class="gres">${items
            .map((parts, i) => {
              const b = compact
                ? ""
                : `<button type="button" data-use="${i}">${parts.length > 1 ? t("В переменные", "To variables") : t("В переменную", "To variable")}</button>`;
              return parts.length > 1
                ? parts
                    .map((p, j) => `<div class="gr"><small>${esc(p.label)}</small>${line(p.value, j ? "" : b, i, j)}</div>`)
                    .join("")
                : `<div class="gr">${line(parts[0].value, b, i, 0)}</div>`;
            })
            .join("")}</div>${
            items[0].length > 1
              ? `<p class="hint">${t("Появятся две переменные:", "This adds two variables:")} ${items[0].map((p) => `<span class="key">${esc(name)}_${p.suffix}</span>`).join(t(" и ", " and "))}.</p>`
              : ""
          }`
        : "";
      const u = compact && q("[data-use]");
      if (u) u.hidden = !items.length;
      const all = q("[data-all1]");
      if (all) all.disabled = !items.length;
      q(".gs").textContent = k.bits && items.length ? strength(k.bits(o)) : "";
    }
    async function again() {
      const mine = ++run,
        o = values(),
        go = q("[data-again]"),
        err = q("[data-err]"),
        n = amount();
      let got = [],
        text = "";
      if (k.manual) go.disabled = true;
      try {
        for (let i = 0; i < n; i++) {
          const x = k.make(o, api),
            v = x instanceof Promise ? await x : x;
          got.push(typeof v == "string" ? [{ value: v, store: v }] : v);
        }
      } catch (e) {
        got = [];
        text = e.message;
      }
      // пока ключ создавался, выбрали другой вид или изменили настройки
      if (mine !== run) return;
      go.disabled = false;
      err.textContent = text;
      items = got;
      out();
    }
    async function copy(i = 0, j = 0, b = q(`[data-copy="${i}"][data-part="${j}"]`), value = items[i]?.[j]?.value) {
      if (!b || value === undefined) return;
      const was = (b.dataset.was ??= b.textContent);
      let ok = true;
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        ok = false;
      }
      b.textContent = ok ? t("Скопировано", "Copied") : t("Нет доступа", "No access");
      clearTimeout(b.timer);
      b.timer = setTimeout(() => (b.textContent = was), 1500);
    }
    function choose(id) {
      run++;
      k = byId.get(id);
      conf.kind = id;
      save();
      draw();
    }
    function changed() {
      save();
      seen = version;
      run++;
      // готовый ключ относился к прежним настройкам
      if (k.manual) {
        items = [];
        q("[data-again]").disabled = false;
        q("[data-err]").textContent = "";
        out();
      } else again();
    }
    root.oninput = (e) => {
      const el = e.target,
        d = el.dataset;
      if (d.kind) {
        choose(el.value);
        return q("[data-kind]").focus();
      }
      if (d.count) {
        conf.count = +el.value;
        save();
        seen = version;
        const a = q("[data-all1]");
        // кнопка «Скопировать все» зависит от числа вариантов
        if (conf.count > 1 !== !!a) {
          draw();
          return q("[data-count]").focus();
        }
        return again();
      }
      if (!d.o) return;
      conf[k.id] = { ...conf[k.id], [d.o]: el.type == "checkbox" ? el.checked : el.value };
      changed();
    };
    // пустое или слишком большое число заменяем на то, что использовано
    root.onchange = (e) => {
      if (e.target.type == "number") e.target.value = values()[e.target.dataset.o];
    };
    root.onkeydown = (e) => {
      if (e.key == "Enter" && !e.ctrlKey && !e.metaKey && e.target.matches("input[data-o]")) {
        e.preventDefault();
        again();
      }
    };
    root.onclick = (e) => {
      const b = e.target.closest("button"),
        d = b?.dataset;
      if (!d) return;
      if (d.kd) {
        choose(d.kd);
        q(`[data-kd="${d.kd}"]`).focus();
      } else if (d.q) {
        const i = q(`[data-o="${d.to}"]`);
        i.value = d.q;
        i.dispatchEvent(new Event("input", { bubbles: true }));
      } else if (d.again !== undefined) again();
      else if (d.all1 !== undefined) copy(0, 0, b, items.map((x) => x[0].value).join("\n"));
      else if (d.copy) copy(+d.copy, +d.part, b);
      else if (d.use && items[+d.use]) use(items[+d.use], k);
    };
    draw();
    return {
      again,
      copy: () => copy(),
      /** Настройки общие: если их изменили в форме, показываем новые */
      sync: () => {
        if (seen !== version) draw();
      },
    };
  }
  return { mount };
}
