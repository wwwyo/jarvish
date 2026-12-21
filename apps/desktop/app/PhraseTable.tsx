import type { ReactNode } from 'react';

export function PhraseTable({
  label,
  head,
  phrases,
  children,
}: {
  label: string;
  head: string;
  phrases: string[];
  children: ReactNode;
}) {
  return (
    <table className="phrase-table" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">{head}</th>
          {phrases.map((each) => (
            <th key={each} scope="col">
              {each}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

export function PhraseRow({ head, cells }: { head: ReactNode; cells: ReactNode[] }) {
  return (
    <tr>
      <th scope="row">{head}</th>
      {cells.map((cell, index) => (
        <td key={index}>{cell}</td>
      ))}
    </tr>
  );
}
