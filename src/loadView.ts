import { moduleLoader } from "./loadModule";

export const loadView = moduleLoader("view", () => import("./view"));
