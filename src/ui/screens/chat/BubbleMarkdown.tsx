import { createContext, memo, useContext, useState, type Ref } from 'react'
import { Link } from 'react-router-dom'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowUpRight } from 'lucide-react'
import type { Root, Element } from 'hast'
import type { ChatMessage } from '@/domain/types'
import { useUiStore } from '@/app/store'
import { taskLine } from '@/domain/chatTasks'
import { useT } from '@/app/i18n/useT'
import { mediaLabelKey } from '@/app/i18n/media'
import { citationTitle, noteDestination, webUrl, type NoteSource } from './bubbleContent'
import { TaskReminder } from './TaskReminder'

// Read the actual Markdown link destinations, including GFM autolinks and
// reference links. An image, raw HTML or a URL inside code is not a citation.
function addUnlinkedSources(links: Map<string, string>) {
  return () => (tree: Root) => {
    const remaining = new Map(links)
    function visit(parent: Root | Element) {
      for (const child of parent.children) {
        if (child.type !== 'element') continue
        if (child.tagName === 'a' && child.children.length) {
          const url = webUrl(String(child.properties.href))
          if (url) remaining.delete(url)
        }
        visit(child)
      }
    }
    visit(tree)
    if (!remaining.size) return
    tree.children.push({
      type: 'element', tagName: 'aside', properties: {},
      children: Array.from(remaining, ([href, title]) => ({
        type: 'element', tagName: 'a', properties: { href },
        children: [{ type: 'text', value: title }],
      })),
    })
  }
}

function InlineCitation({ note }: { note: NoteSource }) {
  const t = useT()
  const title = citationTitle(note) || t(note.media ? mediaLabelKey(note.media) : 'chat.bubble.untitled')
  return (
    <span className="reply-citation-wrap">
      {t('chat.bubble.openQuote')}
      <Link className="reply-citation" {...noteDestination(note)} aria-label={t('chat.bubble.openNote', { title })}>
        {title}
      </Link>
      {t('chat.bubble.closeQuote')}
    </span>
  )
}

// Keep the link renderer mounted as streaming updates extend the paragraph.
const InlineNotes = createContext<ReadonlyMap<number, NoteSource[]>>(new Map())

const TaskMessage = createContext<ChatMessage | null>(null)
const TaskItem = createContext<Element | undefined>(undefined)

const components: Components = {
  li: ({ node, children, ...rest }) => (
    <TaskItem value={node}><li {...rest}>{children}</li></TaskItem>
  ),
  input: function ChecklistInput({ checked }) {
    const t = useT()
    const item = useContext(TaskItem)
    const line = item?.position?.start.line ?? 0
    const msg = useContext(TaskMessage)
    const [failed, setFailed] = useState(false)
    const editable = msg && !msg.streaming && !msg.interrupted && !msg.error && taskLine(msg.content, line)
    return <>
      <input type="checkbox" checked={!!checked} disabled={!editable}
        aria-label={t('focus.check', { n: line })}
        onChange={e => {
          if (!editable) return
          setFailed(false)
          void useUiStore.getState().setChatTask(msg, line, e.target.checked).catch(() => setFailed(true))
        }} />
      {editable && item && <TaskReminder message={msg} line={line} item={item} />}
      {failed && <span role="alert" className="text-xs text-catFail">{t('focus.notSaved')}</span>}
    </>
  },
  a: function ReplyLink({ node, href, children }) {
    const notes = useContext(InlineNotes).get(node?.position?.start.offset ?? -1)
    if (notes) return notes.map(note => <InlineCitation key={note.id} note={note} />)
    return href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
        {children || new URL(href).hostname}<ArrowUpRight size={14} aria-hidden />
      </a>
    ) : <>{children}</>
  },
  table: function ReplyTable({ children }) {
    const t = useT()
    return (
      <div className="reply-table" role="region" aria-label={t('chat.bubble.table')} tabIndex={0}>
        <table>{children}</table>
      </div>
    )
  },
}

export const BubbleMarkdown = memo(function BubbleMarkdown({ message, bodyRef, markdown, links, citations, notes }: {
  message: ChatMessage
  bodyRef: Ref<HTMLDivElement>
  markdown: string
  links: Map<string, string>
  citations: Map<number, string[]>
  notes: NoteSource[]
}) {
  const byId = new Map(notes.map(note => [note.id, note]))
  const inline = new Map<number, NoteSource[]>()
  for (const [offset, ids] of citations) {
    inline.set(offset, ids.flatMap(id => byId.get(id) ?? []))
  }
  return (
    <TaskMessage value={message}><InlineNotes value={inline}>
      <div ref={bodyRef} className="reply-markdown">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={links.size ? [addUnlinkedSources(links)] : []}
          skipHtml
          disallowedElements={['img']}
          components={components}
          urlTransform={(raw, key) => {
            const url = key === 'href' && webUrl(raw)
            return url && links.has(url) ? url : undefined
          }}
        >{markdown}</ReactMarkdown>
      </div>
    </InlineNotes></TaskMessage>
  )
})
