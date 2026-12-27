import { noteParts } from '../lib/links';

/** A note as it was typed, with its web addresses as links that open beside the app. */
export function Note({ text }: { text: string }) {
  return (
    <p className="note">
      {noteParts(text).map((part, index) =>
        'href' in part ? (
          <a key={index} href={part.href} target="_blank" rel="noopener noreferrer">
            {part.text}
          </a>
        ) : (
          part.text
        ),
      )}
    </p>
  );
}
