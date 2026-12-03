/**
 * Tests for the link a share actually sends (lib/destination.ts, lib/shareApp.ts).
 *
 * Owner, 2026-12-03: *"how do i make it in a way that when i share anything via a link, that
 * link opens that app if the person has the app in their phone"*. Articles were sharing the
 * WEBSITE url, which can only ever open a browser. These pin the link that replaced it.
 *
 * Same recipe as homeCards.test.ts (`node:test` would need node types the app's tsconfig does
 * not carry), so the api-server's esbuild runs it:
 *
 *   cd /opt/ejazz-media/artifacts/ejazz-media-app
 *   S=./lib/__test_stubs__
 *   ../api-server/node_modules/.bin/esbuild lib/shareLinks.test.ts \
 *     --bundle --platform=node --format=esm \
 *     --alias:react-native=$S/react-native.ts \
 *     --alias:react-native-share=$S/react-native-share.ts \
 *     --alias:expo-asset=$S/expo-asset.ts \
 *     --alias:@/lib/appConfig=$S/appConfig.ts \
 *     --outfile=/tmp/shareLinks.test.mjs && node /tmp/shareLinks.test.mjs
 *
 * The aliases are why __test_stubs__ exists: shareApp.ts imports react-native, which esbuild
 * cannot bundle for node (`import typeof` is Flow syntax).
 */
import { destinationLink, APP_LINK_BASE } from './destination';
import { withAppLink, appShareLink } from './shareApp';

let failed = 0;
function check(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { failed++; console.error(`FAIL  ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
  else console.log(`ok    ${name}`);
}
function truthy(name: string, got: unknown) { check(name, Boolean(got), true); }

// ---- the link itself ------------------------------------------------------
check('an article becomes a verified app link',
  destinationLink('article:123'), `${APP_LINK_BASE}/article/123`);

check('an episode keeps both halves',
  destinationLink('episode:pop-radar:ep12'), `${APP_LINK_BASE}/episode/pop-radar/ep12`);

check('a station play link works too',
  destinationLink('play:xtra'), `${APP_LINK_BASE}/play/xtra`);

check('the host is the one Android verifies for this app',
  APP_LINK_BASE, 'https://control.ejazzug.com/app');

// A link to nowhere is worse than no button at all: the caller hides the button on ''.
check('nonsense is not turned into a link', destinationLink('not a destination'), '');
check('an empty destination gives nothing', destinationLink(''), '');
check('null gives nothing', destinationLink(null), '');
check('a bare verb with no subject gives nothing', destinationLink('article:'), '');

// ---- what gets appended underneath ----------------------------------------
const deep = `${APP_LINK_BASE}/article/123`;

check('a message carrying a deep link gets NO second link',
  withAppLink(`A headline\n${deep}`), `A headline\n${deep}`);

truthy('a message without one still gets the store link',
  withAppLink('Listen to EJazz Xtra').includes('play.google.com'));

truthy('the store link carries the install referrer',
  appShareLink().includes('referrer='));

check('the deep link is matched with its query string too',
  withAppLink(`A headline\n${deep}?w=https%3A%2F%2Fejazzug.com%2Fx`),
  `A headline\n${deep}?w=https%3A%2F%2Fejazzug.com%2Fx`);

truthy('a lookalike host does NOT suppress the store link',
  withAppLink('x\nhttps://control.ejazzug.com.evil.example/app/article/1').includes('play.google.com'));

check('the store link is never added twice',
  withAppLink(withAppLink('Hello')), withAppLink('Hello'));

console.log(failed ? `\n${failed} FAILED` : '\nall share-link tests passed');
if (failed) process.exit(1);
