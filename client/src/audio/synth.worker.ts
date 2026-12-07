/**
 * Sound synthesis off the main thread: the block sounds (sfx.ts) and the effects (effects.ts) are
 * plain sample math, so they are made here and their samples sent back (transferred, not copied).
 * On a slow phone one effect took longer than a frame; made in idle time on the main thread they
 * stalled play when the game started before they were all done.
 */
import type { SoundGroup } from '../../../server/src/sim/blocks.ts'
import { makeEffect, type EffectName } from './effects'
import { makeBreak, makeSound, makeStep, type StepKind } from './sfx'

export type SynthJob = { id: number } & (
  | { kind: 'sound'; group: SoundGroup; variant: number }
  | { kind: 'break'; group: SoundGroup; variant: number }
  | { kind: 'step'; step: StepKind; variant: number }
  | { kind: 'effect'; name: EffectName }
)
export type SynthRequest = { sampleRate: number; jobs: SynthJob[] }
export type SynthResult = { id: number; samples: Float32Array<ArrayBuffer> }

/** what the recipes use of an AudioContext: its rate and plain one-channel buffers */
const fakeContext = (sampleRate: number) =>
  ({
    sampleRate,
    createBuffer: (_channels: number, length: number) => {
      const data = new Float32Array(length)
      return { getChannelData: () => data }
    }
  }) as unknown as BaseAudioContext

self.onmessage = (e: MessageEvent<SynthRequest>) => {
  const ctx = fakeContext(e.data.sampleRate)
  for (const job of e.data.jobs) {
    const buf =
      job.kind === 'sound'
        ? makeSound(ctx, job.group, job.variant)
        : job.kind === 'break'
          ? makeBreak(ctx, job.group, job.variant)
          : job.kind === 'step'
            ? makeStep(ctx, job.step, job.variant)
            : makeEffect(ctx, job.name)
    const samples = buf.getChannelData(0)
    ;(self as unknown as Worker).postMessage({ id: job.id, samples } satisfies SynthResult, [samples.buffer])
  }
}
