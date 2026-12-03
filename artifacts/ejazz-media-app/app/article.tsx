import { Feather } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EditorialPlaceholder, MINI_PLAYER_CLEARANCE } from '@/components/MediaComponents';
import { useColors } from '@/hooks/useColors';
import { NEWS_CATEGORIES, useArticle, useRelatedNews } from '@/lib/news';
import { ShareAppButton } from '@/components/ShareAppButton';
import { destinationLink } from '@/lib/destination';
import { useShareApp } from '@/lib/shareApp';

export default function ArticleScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { shareWithLink } = useShareApp();
  const article = useArticle(id);
  const related = useRelatedNews(article.data?.categoryId, article.data?.id);
  const story = article.data;

  if (article.isLoading) {
    return (
      <View style={[styles.screen, styles.centered, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <ActivityIndicator color={colors.primary} />
        <Text style={styles.statusText}>Loading story…</Text>
      </View>
    );
  }

  if (article.isError || !story) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
          <Pressable onPress={() => router.back()} style={styles.topButton} hitSlop={8}>
            <Feather name="arrow-left" size={20} color={colors.foreground} />
          </Pressable>
        </View>
        <View style={styles.centered}>
          <Feather name="wifi-off" size={28} color={colors.mutedForeground} />
          <Text style={styles.statusTitle}>Couldn’t load this story right now.</Text>
          <Pressable onPress={() => article.refetch()}><Text style={styles.retry}>TRY AGAIN</Text></Pressable>
        </View>
      </View>
    );
  }

  const publishedDate = story.publishedAt
    ? new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
        .format(new Date(story.publishedAt))
        .toUpperCase()
    : '';
  /* THE SHARED LINK OPENS THE APP (owner, 2026-12-03: "how do i make it in a way that when
     i share anything via a link, that link opens that app if the person has the app in their
     phone"). It used to share story.link -- the website -- which could only ever open a
     browser. The deep link is the one Android verifies for this app, so a friend WITH the app
     lands on this story inside it; `?w=` carries the website page so a friend WITHOUT the app
     still gets to read the story instead of being dropped on a store listing.

     Falls back to the plain website link if the destination grammar does not recognise the
     id, so a share is never a dead link. */
  const deepLink = destinationLink(`article:${story.id}`);
  const readUrl = deepLink && story.link
    ? `${deepLink}?w=${encodeURIComponent(story.link)}`
    : deepLink || story.link;
  const shareMessage = readUrl ? `${story.title}\n${readUrl}` : `${story.title} — EJazz News`;

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: MINI_PLAYER_CLEARANCE + insets.bottom }}>
        <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
          <Pressable onPress={() => router.back()} style={styles.topButton} hitSlop={8}>
            <Feather name="arrow-left" size={20} color={colors.foreground} />
          </Pressable>
          {/* The corner shares THE APP; the button under the story shares THE STORY.
              Owner, 2026-12-03: two different things that used to be one ambiguous icon. */}
          <ShareAppButton style={styles.topButton} />
        </View>

        {/* `contain`, with the 16:9 box in the stylesheet: every cover this box draws is
            1200x675 so it fills exactly, and the occasional square one is shown whole
            instead of having its headline cropped off. Nothing here is ever cut. */}
        {story.imageUrl ? (
          <Image source={story.imageUrl} contentFit="contain" style={styles.heroImage} />
        ) : (
          <EditorialPlaceholder label={story.category} style={styles.heroImage} />
        )}

        <View style={styles.article}>
          <Text style={styles.category}>{story.category}</Text>
          <Text style={styles.title}>{story.title}</Text>
          <View style={styles.byline}>
            <Text style={styles.bylineText}>{story.author.toUpperCase()}</Text>
            <Text style={styles.bylineDot}>•</Text>
            <Text style={styles.bylineText}>{story.time}</Text>
            {publishedDate ? <Text style={styles.bylineText}>• {publishedDate}</Text> : null}
          </View>
          {story.excerpt ? <Text style={styles.lede}>{story.excerpt}</Text> : null}
          {story.content.map((paragraph, index) => (
            <Text key={`${story.id}-${index}`} style={styles.body}>{paragraph}</Text>
          ))}

          {/* SHARE SITS UNDER THE STORY, NOT IN THE CORNER. Owner, 2026-12-03: "the buttons
              should be in the article not the top, corner". A bare icon in the header is a
              thing you have to go looking for; a labelled button where the article ends is
              offered at the moment someone has just finished reading and might pass it on.

              THE APP LINK TRAVELS WITH THE ARTICLE (owner, 2026-11-22: deep links to the
              store on articles and podcasts too). This screen was the one share in the app
              that went out raw -- the story's own link and nothing else -- so an article
              doing the rounds on WhatsApp pointed at the website and never at the app.
              `shareWithLink` appends the Play Store link, carrying the install referrer that
              lets the Play Console count installs that began with a share. */}
          <Pressable
            onPress={() => shareWithLink(shareMessage)}
            accessibilityRole="button"
            accessibilityLabel={`Share ${story.title}`}
            style={({ pressed }) => [
              styles.shareButton,
              { borderColor: colors.primary, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Feather name="share-2" size={13} color={colors.primary} />
            <Text style={[styles.shareLabel, { color: colors.primary }]}>SHARE</Text>
          </Pressable>
        </View>

        <View style={styles.related}>
          <Text style={styles.relatedLabel}>MORE IN {story.category}</Text>
          {related.isLoading ? <ActivityIndicator color={colors.primary} /> : null}
          {related.data?.map((item) => (
            <Pressable key={item.id} onPress={() => router.replace(`/article?id=${item.id}`)} style={styles.relatedItem}>
              {item.imageUrl ? (
                <Image source={item.imageUrl} contentFit="cover" style={styles.relatedImage} />
              ) : (
                <EditorialPlaceholder label={item.category} style={styles.relatedImage} />
              )}
              <View style={styles.relatedCopy}>
                <Text style={styles.relatedTitle}>{item.title}</Text>
                <Text style={styles.relatedDate}>{item.dateLabel}</Text>
              </View>
            </Pressable>
          ))}
          {related.isError ? (
            <Pressable onPress={() => related.refetch()}>
              <Text style={styles.relatedRetry}>Couldn’t load related stories. Tap to retry.</Text>
            </Pressable>
          ) : null}
        </View>

        {/* WHERE ELSE TO GO (owner, task #3). "More in <category>" above is four stories from
            this one's own category; these chips are the way OUT of it, into any other. They
            push News with the `category` param it already understands from an aimed tap, so
            there is one route into a filtered News screen, not two.
            The story's own category is marked rather than hidden: its list holds more than the
            four shown above. */}
        <View style={styles.categoryChips}>
          <Text style={styles.relatedLabel}>READ MORE EJAZZ</Text>
          <View style={styles.chipWrap}>
            {NEWS_CATEGORIES.map((category) => {
              const isOwn = category.id === story.categoryId;
              return (
                <Pressable
                  key={category.id}
                  onPress={() => router.push({ pathname: '/(tabs)/news', params: { category: String(category.id) } })}
                  accessibilityRole="button"
                  accessibilityLabel={`Open ${category.label} stories`}
                  style={[styles.chip, isOwn && styles.chipOwn]}
                >
                  <Text style={[styles.chipText, isOwn && styles.chipTextOwn]}>{category.label.toUpperCase()}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  // Owner, 2026-12-03: "the stories one is too big". It was a full-width 48pt pill, which
  // read as the point of the page rather than as something offered after the reading. Now it
  // hugs its own words and sits to the left, the size of a byline.
  shareButton: {
    alignSelf: 'flex-start',
    flexDirection: 'row', alignItems: 'center', gap: 7,
    marginTop: 22, paddingVertical: 8, paddingHorizontal: 14,
    borderRadius: 999, borderWidth: 1,
  },
  shareLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.7 },

  screen: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 13, paddingHorizontal: 30 },
  topBar: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 10 },
  topButton: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0D2A57' },
  // 16:9, NOT A FIXED HEIGHT (owner, 2026-12-02: *"when you tap read articles, the featured
  // image is zoomed and some items in the design are cropped"*). Every article cover this box
  // draws is 1200x675 -- exactly 16:9 -- and a fixed 290pt box on a ~390pt-wide phone is 4:3,
  // so `contentFit: cover` scaled the picture up and cut the top and bottom off it. On a
  // photograph that is merely a crop; on a DRAWN cover it removes the headline and the credit
  // line, which is the licence obligation. aspectRatio lets the height follow the width, so
  // the whole design is shown at any screen size.
  heroImage: { width: '100%', aspectRatio: 16 / 9 },
  article: { paddingHorizontal: 20, paddingTop: 27 },
  category: { color: '#FF6B6B', fontSize: 10, fontWeight: '700', letterSpacing: 1.5 },
  title: { color: '#F7F9FC', fontSize: 34, lineHeight: 39, fontWeight: '700', letterSpacing: -1.3, marginTop: 11 },
  byline: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 16 },
  bylineText: { color: '#7890AE', fontSize: 10, fontWeight: '700', letterSpacing: 1.1 },
  bylineDot: { color: '#E43B48' },
  lede: { color: '#F7F9FC', fontSize: 18, lineHeight: 27, fontWeight: '600', marginTop: 28 },
  body: { color: '#CAD5E4', fontSize: 16, lineHeight: 27, marginTop: 22 },
  related: { marginTop: 39, paddingHorizontal: 20, paddingTop: 24, borderTopWidth: 1, borderTopColor: '#204570' },
  relatedLabel: { color: '#A7B7CC', fontSize: 10, fontWeight: '700', letterSpacing: 1.5, marginBottom: 17 },
  relatedItem: { flexDirection: 'row', alignItems: 'center', gap: 13, marginBottom: 15 },
  relatedImage: { width: 80, height: 70 },
  relatedCopy: { flex: 1, gap: 6 },
  relatedTitle: { color: '#F7F9FC', fontSize: 14, lineHeight: 19, fontWeight: '600' },
  relatedDate: { color: '#7890AE', fontSize: 9, fontWeight: '700', letterSpacing: 1 },
  relatedRetry: { color: '#A7B7CC', fontSize: 13, lineHeight: 19, paddingVertical: 12 },
  categoryChips: { marginTop: 10, paddingHorizontal: 20, paddingTop: 24, borderTopWidth: 1, borderTopColor: '#204570' },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 38, justifyContent: 'center', paddingHorizontal: 13, borderWidth: 1, borderColor: '#2C4B75' },
  chipOwn: { borderColor: '#E43B48' },
  chipText: { color: '#A7B7CC', fontSize: 10, fontWeight: '700', letterSpacing: 1 },
  chipTextOwn: { color: '#F7F9FC' },
  statusTitle: { color: '#F7F9FC', fontSize: 18, fontWeight: '600', textAlign: 'center' },
  statusText: { color: '#A7B7CC', fontSize: 14 },
  retry: { color: '#E43B48', fontSize: 11, fontWeight: '700', letterSpacing: 1.2, padding: 10 },
});