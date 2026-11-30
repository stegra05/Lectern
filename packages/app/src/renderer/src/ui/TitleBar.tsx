import type { ReactNode } from 'react'

export function TitleBar({
  left,
  centre,
  right,
}: {
  left?: ReactNode
  centre?: ReactNode
  right?: ReactNode
}) {
  return (
    <header className="titlebar" data-platform={window.lectern.platform}>
      <div className="titlebar-left">{left}</div>
      {centre && <div className="titlebar-centre">{centre}</div>}
      <div className="titlebar-right">{right}</div>
    </header>
  )
}
