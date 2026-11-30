import { useStore } from '../store.ts'
import { Icon } from '../ui/Icon.tsx'
import { CardsPanel } from './panels/CardsPanel.tsx'
import { CoursePanel } from './panels/CoursePanel.tsx'
import { RunPanel } from './panels/RunPanel.tsx'

export function SidePanel() {
  const panel = useStore((s) => s.panel)
  const course = useStore((s) => s.course)
  const closePanel = useStore((s) => s.closePanel)
  const runPanelEmpty = useStore((s) => s.panel === 'run' && !s.run && !s.failure)
  if (!panel || !course || runPanelEmpty) return null

  const close = (
    <button
      type="button"
      className="panel-close row"
      aria-label="Close the panel"
      onClick={closePanel}
    >
      <Icon name="close" size={10} stroke={1.8} />
    </button>
  )

  return (
    <aside id="side-panel" key={panel} className="panel col material" aria-label={LABELS[panel]}>
      {panel === 'course' && <CoursePanel close={close} />}
      {panel === 'run' && <RunPanel close={close} />}
      {panel === 'cards' && <CardsPanel close={close} />}
    </aside>
  )
}

const LABELS = { course: 'Course details', run: 'Making your cards', cards: 'Cards' } as const
