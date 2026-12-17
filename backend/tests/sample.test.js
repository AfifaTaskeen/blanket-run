import { describe, it, expect } from 'vitest';

// Sample test: proves Vitest and ES modules are wired up.
// It is not an application test. Real tests start in Chunk 1C.
describe('test setup', () => {
  it('runs a test with ES modules', () => {
    expect(1 + 1).toBe(2);
  });
});
