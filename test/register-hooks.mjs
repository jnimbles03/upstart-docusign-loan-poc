import { register } from "node:module";

const hook = new URL("./alias-hook.mjs", import.meta.url);
register(hook, import.meta.url);
