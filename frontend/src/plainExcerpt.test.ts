import { describe, expect, it } from 'vitest'
import { plainExcerpt } from './plainExcerpt'

describe('plainExcerpt', () => {
  it('removes inline Markdown and joins list items', () => {
    expect(
      plainExcerpt(
        'Separate **retrieval**, *generation*, and the `corpus`. - **Recall@k** on gold - **nDCG** graded',
      ),
    ).toBe('Separate retrieval, generation, and the corpus. Recall@k on gold, nDCG graded')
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

  it('drops a table and keeps the text on both sides', () => {
    expect(
      plainExcerpt(
        'Results: | Model | Latency | | --- | ---: | | MiniLM | 12 ms | | BGE | | Start with MiniLM.',
      ),
    ).toBe('Results: Start with MiniLM.')
  })

  it.each([
    'Before. | Model | Latency | Reca',
    'Before. | Model | Latency | | --- | -',
    'Before. | Model | Latency | | --- | --- | |',
    'Before. | Model | Latency | | --- | --- | | MiniLM | 12',
  ])('drops a table cut off by truncation: %s', (excerpt) => {
    expect(plainExcerpt(excerpt)).toBe('Before.')
  })

  it('keeps pipes that are not a table', () => {
    expect(plainExcerpt('Run cat notes | sort | uniq')).toBe('Run cat notes | sort | uniq')
  })
})
