/** Переменная в том виде, в каком её видит интерфейс. У скрытой `value` пустое. */
export type Variable = {
  /** Полный путь проекта или группы */
  e: string;
  key: string;
  value: string;
  env: string;
  mask: boolean;
  prot: boolean;
  hidden: boolean;
  type: "env_var" | "file";
  raw: boolean;
  desc: string;
};

/** Проект или группа. `edit: false` у групп, которые нужны только для дерева. */
export type Entity = { id: string; path: string; t: "p" | "g"; gid: number; edit: boolean };

/** Правка из черновика: `before: null` это создание, `after: null` удаление. */
export type Item = {
  before: Variable | null;
  after: Variable | null;
  /** Переменные групп, которые проект получит вместо удаляемой копии */
  need?: Need[];
};
export type Need = Pick<Variable, "e" | "key" | "env" | "value" | "prot" | "hidden" | "type" | "raw">;
export type ItemResult = { ok: boolean; error?: string };

export type Snapshot = { entities: Entity[]; vars: Variable[]; unread: { path: string; error: string }[] };

export const slot = (v: { key: string; env: string }) => v.key + "\n" + v.env;
