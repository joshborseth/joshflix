import { Schema } from 'effect'
import { defineTaggedUnion } from 'foldkit/schema'

import { ContinueCard, LibraryEntry, VideoRef } from './media'

/** What a card's "⋯" menu acts on. */
export const CardSubject = defineTaggedUnion({
  ContinueWatching: { card: ContinueCard },
  Title: { id: Schema.String, entry: LibraryEntry },
  Episode: {
    video: VideoRef,
    name: Schema.String,
    isWatched: Schema.Boolean,
    isFirst: Schema.Boolean,
  },
})
export type CardSubject = typeof CardSubject.Type
