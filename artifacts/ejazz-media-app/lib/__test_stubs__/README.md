Stand-ins for the native modules a share helper imports, so `lib/shareLinks.test.ts` can be
bundled and run under plain node. They exist only for that: nothing in the app imports them,
and they are not part of a build.
