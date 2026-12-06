import {fileURLToPath} from "node:url";

export const artifact = (name: string) => fileURLToPath(new URL(`../../.runtime/${name}`, import.meta.url));
