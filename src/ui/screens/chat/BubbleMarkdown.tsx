import { memo, type Ref } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowUpRight } from 'lucide-react'
import type { Root, Element } from 'hast'
import { useT } from '@/app/i18n/useT'
import { webUrl } from './bubbleContent'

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

const components: Components = {
  a: ({ href, children }) => href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
      {children || new URL(href).hostname}<ArrowUpRight size={14} aria-hidden />
    </a>
  ) : <>{children}</>,
  table: function ReplyTable({ children }) {
    const t = useT()
    return (
      <div className="reply-table" role="region" aria-label={t('chat.bubble.table')} tabIndex={0}>
        <table>{children}</table>
      </div>
    )
  },
}

export const BubbleMarkdown = memo(function BubbleMarkdown({ bodyRef, markdown, links }: {
  bodyRef: Ref<HTMLDivElement>
  markdown: string
  links: Map<string, string>
}) {
  return (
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
  )
})
