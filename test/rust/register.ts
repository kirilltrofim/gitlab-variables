// Подменяет сервер на Node сервером на Rust: node --import ./test/rust/register.ts --test "test/*.test.ts"
import { registerHooks } from "node:module";

const bridge = new URL("./bridge.ts", import.meta.url).href;
registerHooks({
  resolve: (spec, context, next) =>
    /^\.\.\/server\/\w+\.ts$/.test(spec) ? { url: bridge, format: "module-typescript", shortCircuit: true } : next(spec, context),
});
