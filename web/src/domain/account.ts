import { Array, Option, Schema } from 'effect'

export const Status = Schema.Struct({
  isConfigured: Schema.Boolean,
  maybeRdUsername: Schema.OptionFromNullOr(Schema.String),
  maybeRdPremiumUntil: Schema.OptionFromNullOr(Schema.String),
  maybeRdPremiumDays: Schema.OptionFromNullOr(Schema.Number),
  version: Schema.String,
}).pipe(
  Schema.encodeKeys({
    isConfigured: 'configured',
    maybeRdUsername: 'rd_username',
    maybeRdPremiumUntil: 'rd_premium_until',
    maybeRdPremiumDays: 'rd_premium_days',
  }),
)
export type Status = typeof Status.Type

export const SetupRequest = Schema.Struct({ rdApiKey: Schema.String }).pipe(
  Schema.encodeKeys({ rdApiKey: 'rd_api_key' }),
)

export const WebSettings = Schema.Struct({
  isSubtitlesEnabled: Schema.Boolean,
  subtitleLanguages: Schema.Array(Schema.String),
  maybeAudioLanguage: Schema.OptionFromNullOr(Schema.String),
  isAutoplayNextEnabled: Schema.Boolean,
}).pipe(
  Schema.encodeKeys({
    isSubtitlesEnabled: 'subtitles_enabled',
    subtitleLanguages: 'subtitle_languages',
    maybeAudioLanguage: 'audio_language',
    isAutoplayNextEnabled: 'autoplay_next',
  }),
)
export type WebSettings = typeof WebSettings.Type

/** One field of `PATCH /api/settings`. */
export const SettingsChange = Schema.Union([
  Schema.Struct({ isSubtitlesEnabled: Schema.Boolean }).pipe(
    Schema.encodeKeys({ isSubtitlesEnabled: 'subtitles_enabled' }),
  ),
  Schema.Struct({ subtitleLanguages: Schema.Array(Schema.String) }).pipe(
    Schema.encodeKeys({ subtitleLanguages: 'subtitle_languages' }),
  ),
  Schema.Struct({
    maybeAudioLanguage: Schema.OptionFromNullOr(Schema.String),
  }).pipe(Schema.encodeKeys({ maybeAudioLanguage: 'audio_language' })),
  Schema.Struct({ isAutoplayNextEnabled: Schema.Boolean }).pipe(
    Schema.encodeKeys({ isAutoplayNextEnabled: 'autoplay_next' }),
  ),
])
export type SettingsChange = typeof SettingsChange.Type

/** Languages offered for subtitles and audio, as ISO 639-2 codes. */
export const LANGUAGES: ReadonlyArray<
  Readonly<{ code: string; name: string }>
> = [
  { code: 'eng', name: 'English' },
  { code: 'spa', name: 'Spanish' },
  { code: 'fre', name: 'French' },
  { code: 'ger', name: 'German' },
  { code: 'ita', name: 'Italian' },
  { code: 'por', name: 'Portuguese' },
  { code: 'dut', name: 'Dutch' },
  { code: 'swe', name: 'Swedish' },
  { code: 'nor', name: 'Norwegian' },
  { code: 'dan', name: 'Danish' },
  { code: 'fin', name: 'Finnish' },
  { code: 'pol', name: 'Polish' },
  { code: 'rus', name: 'Russian' },
  { code: 'tur', name: 'Turkish' },
  { code: 'ara', name: 'Arabic' },
  { code: 'heb', name: 'Hebrew' },
  { code: 'hin', name: 'Hindi' },
  { code: 'jpn', name: 'Japanese' },
  { code: 'kor', name: 'Korean' },
  { code: 'chi', name: 'Chinese' },
]

export const languageName = (code: string): string =>
  Option.match(
    Array.findFirst(LANGUAGES, language => language.code === code),
    { onNone: () => code.toUpperCase(), onSome: ({ name }) => name },
  )
