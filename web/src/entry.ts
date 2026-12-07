import { Effect } from 'effect'
import { Runtime } from 'foldkit'

import { Caps } from './domain/playback'
import { Flags, makeApplication } from './main'

const HEVC_MAIN = 'video/mp4; codecs="hvc1.1.6.L120.90"'
const HEVC_MAIN_10 = 'video/mp4; codecs="hvc1.2.4.L153.90"'
const HLS = 'application/vnd.apple.mpegurl'

/** Whether this browser decodes a codec, through Media Source Extensions
 *  (hls.js) or, on iPhone, through the video element itself. */
const canDecode = (video: HTMLVideoElement, type: string): boolean =>
  (typeof window.MediaSource !== 'undefined' &&
    window.MediaSource.isTypeSupported(type)) ||
  video.canPlayType(type) === 'probably'

const isPhone = (): boolean =>
  window.matchMedia('(pointer: coarse)').matches &&
  Math.min(window.screen.width, window.screen.height) < 600

const measureCaps = (): Caps => {
  const video = document.createElement('video')
  return {
    hevc: canDecode(video, HEVC_MAIN),
    hevcMain10: canDecode(video, HEVC_MAIN_10),
    nativeHls: video.canPlayType(HLS) !== '',
    maxHeight: isPhone() ? 1080 : 2160,
  }
}

const flags: Effect.Effect<Flags> = Effect.sync(() => ({
  caps: measureCaps(),
  currentYear: new Date().getFullYear(),
}))

Runtime.run(makeApplication(document.getElementById('root')), { flags })
