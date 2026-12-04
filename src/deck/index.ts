import { parseDeck } from "../shared/feud";
import raw from "./questions.json";
import rawFastMoney from "./fast-money.json";

/** The deck, validated at import time: a malformed questions.json fails the build and tests. */
export const DECK = parseDeck(raw);

/** Fast Money (bonus round) questions, same shape; each game picks 5 at random. */
export const FAST_MONEY_DECK = parseDeck(rawFastMoney, "src/deck/fast-money.json");
