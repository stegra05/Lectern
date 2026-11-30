import renderMathInElement from 'katex/contrib/auto-render'
import 'katex/dist/katex.min.css'
import { useEffect, useRef } from 'react'

export function Tex({
  as: Tag,
  className,
  html,
}: {
  as: 'b' | 'span'
  className: string
  html: string
}) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!ref.current) return
    ref.current.innerHTML = html
    renderMathInElement(ref.current, {
      delimiters: [
        { left: '\\[', right: '\\]', display: true },
        { left: '\\(', right: '\\)', display: false },
      ],
      throwOnError: false,
    })
  }, [html])
  return <Tag ref={ref} className={className} />
}
