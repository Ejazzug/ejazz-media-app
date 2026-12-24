/**
 * Tests for the song-fact MATCHING key, and specifically for Centova's BPM coming off it.
 *
 * There is no test runner in this repo, so it is bundled and run directly:
 *
 *   cd artifacts/api-server
 *   npx esbuild src/lib/songFactsKey.test.ts --bundle --platform=node --format=cjs \
 *     --outfile=/tmp/songFactsKey.test.cjs \
 *     && NODE_ENV=production DATABASE_URL=postgres://unused:unused@127.0.0.1:1/unused \
 *        node /tmp/songFactsKey.test.cjs
 *
 * THAT RECIPE IS NOT THE ONE THE OTHER TEST FILES USE, and each difference is a thing that
 * failed first. `songFacts.ts` imports the database and the Gemini client; nothing here
 * touches either, but importing the module builds them, so all three have to be satisfied:
 *
 *  - `--format=cjs`, not esm: `pg` reaches for `require("events")` and an ESM bundle throws
 *    "Dynamic require of events is not supported".
 *  - NOT `--packages=external`: left external, `@workspace/db` fails at run time with
 *    ERR_UNSUPPORTED_DIR_IMPORT on lib/db/src/schema.
 *  - `DATABASE_URL` set to anything: the db client is built at import and refuses without
 *    one. Nothing connects -- `pg` dials on first query and there is no query here.
 *  - `NODE_ENV=production`: otherwise pino wants its pino-pretty transport, which is not
 *    resolvable from a bundle.
 *
 * The real cure is to move these three pure functions into a module of their own -- the
 * schema docstring already claims they live in `lib/trackKey.ts`, which does not exist. Left
 * alone on purpose: that is a refactor across several files, and this change is meant to be
 * small enough to deploy on its own.
 *
 * WHAT THIS IS ABOUT. Centova writes the tempo into the title it broadcasts, so the same song
 * reached this service keyed two ways -- "bad dreams 125" off the stream, "bad dreams" from a
 * clean source -- and nothing stripped it. 50 songs ended up with two rows each, the unique
 * (artist_key, title_key) index satisfied by both. In every pair the BPM-keyed row is the
 * unproofread `ai` one and the clean row is the human-proofread one with extra wordings, so a
 * stream carrying a tempo served the WORSE fact and left the curated one unreachable.
 */
import { artistKey, titleKey } from "./songFacts";

let pass = 0, fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a === b) { pass++; return; }
  fail++;
  console.error(`FAIL ${name}\n  expected ${b}\n  actual   ${a}`);
}

// --- the tempo comes off ---
check("a plain BPM", titleKey("Bad Dreams 125"), "bad dreams");
check("Centova writing it twice", titleKey("Havana 105 105"), "havana");
check("Centova's double space", titleKey("Without Me  136"), "without me");
check("a clean title is unchanged", titleKey("Bad Dreams"), "bad dreams");
check("the dirty and clean forms now MEET",
  titleKey("Bad Dreams 125"), titleKey("Bad Dreams"));
check("a tempo behind a feat. tail", titleKey("Last Last (feat. X) 120"), "last last");

// --- what must NOT be mistaken for a tempo ---
// The order of operations is load-bearing: normKey turns an apostrophe into a space, so a
// strip applied AFTER it would read "Summer of '69" as a tempo and leave "summer of".
check("an apostrophe year survives", titleKey("Summer of '69"), "summer of 69");
check("a sequel number survives", titleKey("Slut Me Out 2 128"), "slut me out 2");
check("a title that is only a number keeps its name", titleKey("128"), "128");
check("and so does a bare one with spaces", titleKey("  99  "), "99");
check("below the floor is not a tempo", titleKey("Nothing 59"), "nothing 59");
check("the floor itself is", titleKey("Nothing 60"), "nothing");
check("the ceiling itself is", titleKey("Nothing 200"), "nothing");
check("above the ceiling is not", titleKey("Nothing 201"), "nothing 201");
check("a four-digit year is not a tempo", titleKey("1979"), "1979");
check("a leading number is untouched", titleKey("99 Problems"), "99 problems");
check("a small trailing number is untouched", titleKey("Mambo No 5"), "mambo no 5");
check("empty stays empty", titleKey(""), "");

// --- the artist key is deliberately left alone ---
// An artist really can be called 256: "T Paul 256" and "Truth 256" are named after Uganda's
// dialling code, and their own fact bodies say so.
check("256 is an artist's name, not a tempo",
  artistKey("Tpaul 256"), "tpaul 256");
check("a numbered artist survives", artistKey("21 Savage"), "21 savage");

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
