import { describe, expect, it } from 'vitest'
import { plainExcerpt } from './plainExcerpt'

describe('plainExcerpt', () => {
  it('removes inline Markdown and joins list items', () => {
    expect(
      plainExcerpt(
        'Separate **retrieval**, *generation*, and the `corpus`. - **Recall@k** on gold - **nDCG** graded',
      ),
    ).toBe('Separate retrieval, generation, and the corpus. · Recall@k on gold · nDCG graded')
  })

  it('keeps link text and drops a marker cut off by truncation', () => {
    expect(plainExcerpt('See [the checklist](https://example.com) and **unfinis')).toBe(
      'See the checklist and unfinis',
    )
  })

  it('leaves identifiers and arithmetic alone', () => {
    expect(plainExcerpt('Set max_output_tokens to 2*3*4 for state-of-the-art runs')).toBe(
      'Set max_output_tokens to 2*3*4 for state-of-the-art runs',
    )
  })
})
