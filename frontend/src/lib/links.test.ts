import { describe, expect, it } from 'vitest';
import { noteParts } from './links';

describe('noteParts', () => {
  it('leaves a note without an address as one text', () => {
    expect(noteParts('Mittel steht unter der Spüle')).toEqual([{ text: 'Mittel steht unter der Spüle' }]);
  });

  it('finds an address and keeps the sentence around it', () => {
    expect(noteParts('Plan: https://example.org/plan?a=1. Danke')).toEqual([
      { text: 'Plan: ' },
      { href: 'https://example.org/plan?a=1', text: 'https://example.org/plan?a=1' },
      { text: '. Danke' },
    ]);
  });

  it('keeps a closing bracket that belongs to the address', () => {
    expect(noteParts('(https://example.org/Besen_(Werkzeug))')).toEqual([
      { text: '(' },
      { href: 'https://example.org/Besen_(Werkzeug)', text: 'https://example.org/Besen_(Werkzeug)' },
      { text: ')' },
    ]);
  });

  it('takes nothing but http and https', () => {
    expect(noteParts('javascript:alert(1) ftp://example.org data:text/html,x')).toEqual([
      { text: 'javascript:alert(1) ftp://example.org data:text/html,x' },
    ]);
  });

  it('finds several addresses', () => {
    const parts = noteParts('http://a.example und https://b.example/x');
    expect(parts.filter((part) => 'href' in part).map((part) => part.text)).toEqual(['http://a.example', 'https://b.example/x']);
  });

  it('leaves a broken address as text', () => {
    expect(noteParts('https://')).toEqual([{ text: 'https://' }]);
  });
});
