import { EmojiPicker as Picker } from 'frimousse';
import { useTranslation } from 'react-i18next';

/**
 * Emoji library (frimousse, headless, styled with our tokens). The Emojibase
 * data (Ukrainian and English names, categories, search) is served by this
 * server under /emoji, so nothing is fetched from a CDN and the CSP stays
 * `connect-src 'self'`. Emojis are plain Unicode text in the message.
 */
export default function EmojiPanel({ onPick }: { onPick: (emoji: string) => void }) {
  const { t, i18n } = useTranslation();
  return (
    <Picker.Root
      locale={i18n.language === 'en' ? 'en' : 'uk'}
      emojibaseUrl={`${import.meta.env.BASE_URL}emoji`}
      columns={9}
      onEmojiSelect={({ emoji }) => onPick(emoji)}
      className="isolate flex h-[22rem] w-[min(22rem,calc(100vw-2rem))] flex-col rounded-2xl border border-line bg-surface shadow-lg"
    >
      <div className="flex items-center gap-2 p-2">
        <Picker.Search
          placeholder={t('emoji.search')}
          aria-label={t('emoji.search')}
          className="min-w-0 flex-1 rounded-lg border border-line bg-surface-2 px-3 py-1.5 body-6 placeholder:text-muted focus:border-primary focus:outline-none"
        />
        <Picker.SkinToneSelector aria-label={t('emoji.skinTone')} title={t('emoji.skinTone')} className="flex size-8 items-center justify-center rounded-lg text-lg hover:bg-surface-hover" />
      </div>
      <Picker.Viewport className="relative flex-1 outline-hidden">
        <Picker.Loading className="absolute inset-0 flex items-center justify-center caption-4 text-muted">{t('emoji.loading')}</Picker.Loading>
        <Picker.Empty className="absolute inset-0 flex items-center justify-center caption-4 text-muted">{t('emoji.empty')}</Picker.Empty>
        <Picker.List
          className="select-none pb-1.5"
          components={{
            CategoryHeader: ({ category, ...props }) => (
              <div {...props} className="bg-surface px-3 pt-3 pb-1.5 caption-4 text-muted">
                {category.label}
              </div>
            ),
            Row: ({ children, ...props }) => (
              <div {...props} className="scroll-my-1.5 px-1.5">
                {children}
              </div>
            ),
            Emoji: ({ emoji, ...props }) => (
              <button {...props} className="flex size-9 items-center justify-center rounded-lg text-xl data-active:bg-surface-hover">
                {emoji.emoji}
              </button>
            ),
          }}
        />
      </Picker.Viewport>
    </Picker.Root>
  );
}
