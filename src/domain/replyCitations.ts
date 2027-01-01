// Read old wire formats without treating a URL, a code sample, or the middle
// of a longer identifier as evidence. Only a whole inline code span can be a note.
const tokens = new RegExp([
  /^ {0,3}(\x60{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:^ {0,3}\1[\x60~]*[ \t]*$|(?![\s\S])))?/.source,
  /!?\[[^\]\n]*\](?:\([^\n)]*\)|\[[^\]\n]*\])|^ {0,3}\[[^\]\n]+\]:[^\n]*/.source,
  /(?:[\w+.-]+:\/\/|www\.)[^\s<>\u3000-\u303f，；（）]+/.source,
  /[（(]\s*(?<prefix>同见|参见|见|see(?: also)?\b)[:：]?(?<list>[\w\-,，、;；和与<>\x60*[\]\s]*)(?<end>[）)]|(?![\s\S]))/.source,
  /(?<ticks>\x60+)(?<code>[\s\S]*?)\k<ticks>/.source,
  /<(?<angle>[\w-]+)>|\[(?<bracket>[\w-]+)\]/.source,
  /<[^>\n]*>|(?<bare>[\w-]+)/.source,
].join('|'), 'gim')

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

function bareReference(id: string, input: string, start: number, stop: number) {
  const before = input[start - 1] ?? ''
  const after = input[stop] ?? ''
  if (/[/.@#=\\]/.test(before) || /[/@\\]/.test(after) || /^\.\w/.test(input.slice(stop, stop + 2))) return false
  if (uuid.test(id)) return true
  // Legacy short keys can double as ordinary English words, dates or numbers.
  if (!/[a-z]/i.test(id) || id.length < 2) return false
  return /[-_\d]/.test(id) || (!before && !after) || /[\p{Script=Han}，。；：！？]/u.test(before + after)
}

export function rewriteCitations(
  text: string,
  allowed: ReadonlySet<string>,
  replace: (ids: string[], offset: number) => string,
  partial = false,
) {
  let input = text.replace(/<(think|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
  if (partial) {
    const tail = input.match(/(?<![\w-])[<[\x60]?([\w-]+)$/)
    if (tail && [...allowed].some(id => id !== tail[0] && id.startsWith(tail[1]))) {
      input = input.slice(0, tail.index)
    }
  }
  let markdown = ''
  let cursor = 0
  for (const match of input.matchAll(tokens)) {
    const { list, prefix, end, bare, code, angle, bracket } = match.groups!
    const start = match.index
    const stop = start + match[0].length
    let refs: string[]
    if (list !== undefined) {
      const items = list.split(/[、,，;；和与]|\sand\s|(?<=>)\s+(?=<)/i)
      // Strip only wrapping punctuation. Never join fragments into a real ID.
      refs = end ? items.map(item => item.trim().match(/^[<\x60*[]*([\w-]+)[>\x60*\]]*$/)?.[1] ?? '') : []
      // Keep ordinary prose such as "(see Figure 2)" and "(see below)".
      if (end && !refs.some(id => allowed.has(id)) &&
        (/\w\s+\w/.test(list) || (/^see/i.test(prefix) && /^[a-z ]+$/i.test(list.trim())))) continue
    } else {
      const id = bare ?? code ?? bracket ?? angle
      if (!id || !/^[\w-]+$/.test(id)) continue
      if (!allowed.has(id) && !uuid.test(id)) continue
      if (bare && !bareReference(id, input, start, stop)) continue
      refs = [id]
    }
    markdown += input.slice(cursor, start)
    const valid = [...new Set(refs.filter(id => id && allowed.has(id)))]
    const replacement = valid.length ? replace(valid, markdown.length) : ''
    if (!replacement && list !== undefined) markdown = markdown.replace(/[ \t　]$/, '')
    markdown += replacement
    cursor = stop
  }
  return (markdown + input.slice(cursor)).trimEnd()
}
