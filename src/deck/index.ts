import { parseDeck } from "../shared/feud";
import raw from "./questions.json";

/** The deck, validated at import time: a malformed questions.json fails the build and tests. */
export const DECK = parseDeck(raw);
