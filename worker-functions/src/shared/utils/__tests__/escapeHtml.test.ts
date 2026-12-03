import { escapeHtml } from '../escapeHtml';

describe('escapeHtml', () => {
  it('escapa os 5 caracteres especiais, com & primeiro (sem escape duplo)', () => {
    expect(escapeHtml(`<a href="x" title='y'>&amp;</a>`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;amp;&lt;/a&gt;');
  });

  it('texto comum passa igual', () => {
    expect(escapeHtml('Enquadres 29/11 · 413')).toBe('Enquadres 29/11 · 413');
  });
});
