import { useEffect, useState, type DragEvent } from 'react'
import { fromDrop } from '../picked.ts'
import { useStore } from '../store.ts'
import { Icon } from '../ui/Icon.tsx'
import { TitleBar } from '../ui/TitleBar.tsx'
import { BottomBar } from './BottomBar.tsx'
import { CourseWorkspace } from './CourseWorkspace.tsx'
import { SidePanel } from './SidePanel.tsx'

export function CourseScreen() {
  const course = useStore((s) => s.course)
  const openCourses = useStore((s) => s.openCourses)
  const openSettings = useStore((s) => s.openSettings)
  const addFiles = useStore((s) => s.addFiles)
  const busy = useStore((s) => s.run !== null || s.sending !== null || s.adding !== null)
  const [dropping, setDropping] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const { editor, panel, closeEditor, closePanel } = useStore.getState()
      if (editor) {
        if (!editor.busy) closeEditor()
      } else if (panel) closePanel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!course) return null

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files')

  return (
    <div
      className="course-screen"
      onDragOver={(event) => {
        if (busy || !hasFiles(event)) return
        event.preventDefault()
        setDropping(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={(event) => {
        if (busy || !hasFiles(event)) return
        event.preventDefault()
        setDropping(false)
        void fromDrop(event.dataTransfer).then(addFiles, () => {})
      }}
    >
      <CourseWorkspace />
      <TitleBar
        left={
          <nav aria-label="Location" style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <button type="button" className="crumb" onClick={() => void openCourses()}>
              Courses
            </button>
            <span className="crumb-sep">
              <Icon name="chevronRight" size={11} stroke={1.7} />
            </span>
            <b className="crumb-here clip">{course.name}</b>
          </nav>
        }
        right={
          <button type="button" className="icon-btn" aria-label="Settings" onClick={openSettings}>
            <Icon name="gear" size={16} stroke={1.3} />
          </button>
        }
      />
      <SidePanel />
      <BottomBar />
      {dropping && (
        <div className="drop-veil" aria-hidden="true">
          <div className="drop-veil-card col material">
            <Icon name="doc" size={20} stroke={1.3} />
            <b>Drop your lecture PDFs or their folder</b>
            <span className="t-secondary">One PDF per lecture. They join the course in order.</span>
          </div>
        </div>
      )}
    </div>
  )
}
