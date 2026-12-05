import { describe, it, expect } from 'vitest';

describe('runtime semaphores', () => {
  it('inlineSemaphore has 2 permits and puppeteerSemaphore 3', async () => {
    const { inlineSemaphore, puppeteerSemaphore } = await import('../../src/config/runtime.js');
    expect(inlineSemaphore.available).toBe(2);
    expect(puppeteerSemaphore.available).toBe(3);
  });
});
