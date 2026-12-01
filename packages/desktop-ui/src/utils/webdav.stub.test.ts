import { expect, it } from 'vitest'
import { scheduleDataSync } from './webdav.stub'

it('no-op 且不抛错', () => {
  expect(() => scheduleDataSync()).not.toThrow()
  expect(scheduleDataSync()).toBeUndefined()
})
