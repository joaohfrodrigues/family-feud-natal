import { parseConfig } from "../shared/feud";
import raw from "./config.json";

/** Branding. Safe for the client: it holds no answers. Never import DECK there. */
export const CONFIG = parseConfig(raw);
