// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { wrapQuote } from './quoteLayout'

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' })
const width = (text: string) => Array.from(graphemes.segment(text)).length

describe('wrapQuote', () => {
  it('空输入不占行，保留手动换行、空段和段内空格', () => {
    expect(wrapQuote('', 8, width)).toEqual([])
    expect(wrapQuote('晚风\r\n\r\nA  B\r星光\n', 8, width)).toEqual(['晚风', '', 'A  B', '星光', ''])
    expect(wrapQuote('风\n   \n雨', 2, width)).toEqual(['风', '', '雨'])
  })

  it('整段放得下时只测一次，否则优先在分句处换行', () => {
    const measure = vi.fn(width)
    const text = '晚风起，灯火渐次亮起。'
    expect(wrapQuote(text, width(text), measure)).toEqual([text])
    expect(measure).toHaveBeenCalledTimes(1)
    expect(wrapQuote(text, 8, width)).toEqual(['晚风起，', '灯火渐次亮起。'])
  })

  it('开引号不留在行尾，连续的句末标点不挤到下一行', () => {
    expect(wrapQuote('山下有一座「小城」。', 6, width)).toEqual(['山下有一座', '「小城」。'])
    expect(wrapQuote('他说：“天晴了！”风停了。', 6, width)).toEqual(['他说：', '“天晴了！”', '风停了。'])
    const text = '月亮升起，星光满天。'
    const lines = wrapQuote(text, 4, width)
    expect(lines.join('')).toBe(text)
    expect(lines.every(line => !/^[，。]/u.test(line) && width(line) <= 4)).toBe(true)
  })

  it('在段内给末行留出至少两个字，不跨段借字', () => {
    const lines = wrapQuote('一二三四五六七八九\n十', 4, width)
    expect(lines.slice(0, -1).join('')).toBe('一二三四五六七八九')
    expect(lines.slice(0, -1).every(line => width(line) >= 2 && width(line) <= 4)).toBe(true)
    expect(lines.at(-1)).toBe('十')
  })

  it('句号和后引号不算作末行的第二个字', () => {
    expect(wrapQuote('今天是个好日子。', 7, width).at(-1)).toBe('日子。')
    expect(wrapQuote('“明天会更好。”', 6, width).at(-1)).toBe('更好。”')
  })

  it('保全放得下的英文单词，软换行不带多余空格', () => {
    expect(wrapQuote('用Canvas画图', 6, width)).toEqual(['用', 'Canvas', '画图'])
    expect(wrapQuote("We don't rush", 7, width)).toEqual(['We', "don't", 'rush'])
  })

  it('超长 URL 可以折开，完整保留路径、参数和片段', () => {
    const url = 'https://example.org/long/path/abcdefghijklmnopqrstuvwxyz?a=1&b=%20#part'
    const lines = wrapQuote(url, 9, width)
    expect(lines.join('')).toBe(url)
    expect(lines.every(line => width(line) > 1 && width(line) <= 9)).toBe(true)
  })

  it('超长 URL 在行末附近有路径分隔符时优先在那里断开', () => {
    const url = 'https://example.org/photos/123456789'
    expect(wrapQuote(url, 21, width)).toEqual(['https://example.org/', 'photos/123456789'])
  })

  it('极窄行也只在完整字素簇之间断开', () => {
    const units = ['👩🏽‍💻', '🇨🇳', 'e\u0301', '1️⃣', '👨‍👩‍👧‍👦', '好']
    expect(wrapQuote(units.join(''), 1, width)).toEqual(units)
  })

  it('按整行的实际小数宽度判断，包括字间距', () => {
    const measure = (s: string) => width(s) * 1.25 + (s.includes('山海') ? 0.1 : 0)
    const text = '越过山海去看晚霞。'
    const lines = wrapQuote(text, 5, measure)
    expect(lines.join('')).toBe(text)
    expect(lines.every(line => measure(line) <= 5)).toBe(true)
  })

  it('连一个完整字素都容不下时明确报错', () => {
    expect(() => wrapQuote('好👩🏽‍💻', 1, s => s.includes('👩') ? 2 : width(s))).toThrow(RangeError)
    expect(() => wrapQuote('字', 0, width)).toThrow(RangeError)
  })

  it('160 个不同汉字无需逐字测宽', () => {
    const text = Array.from({ length: 160 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join('')
    const measure = vi.fn(width)
    const lines = wrapQuote(text, 16, measure)
    expect(lines.join('')).toBe(text)
    expect(lines.map(width)).toEqual(Array(10).fill(16))
    expect(measure.mock.calls.length).toBeLessThanOrEqual(40)
  })

  it('重复的候选行在同次排版中只测一次，切换字号后重新测量', () => {
    const measure = vi.fn(width)
    const text = '风月'.repeat(80)
    expect(wrapQuote(text, 8, measure)).toEqual(Array(20).fill('风月风月风月风月'))
    expect(measure.mock.calls.length).toBeLessThanOrEqual(3)
    expect(wrapQuote(text, 8, s => 2 * width(s))).toEqual(Array(40).fill('风月风月'))
  })
})
