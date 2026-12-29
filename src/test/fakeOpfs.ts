class FakeFileHandle {
  private readonly file = new FakeFile()
  readonly name: string

  constructor(name: string) {
    this.name = name
  }

  async createWritable() {
    const parts: Blob[] = []
    const file = this.file
    return {
      async write(data: Blob | BufferSource | string) {
        parts.push(data instanceof Blob ? data : new Blob([data as BlobPart]))
      },
      async close() {
        file.content = new Blob(parts)
      },
      async abort() {},
    }
  }

  async getFile() {
    return new File([this.file.content], this.name)
  }
}

class FakeFile {
  content = new Blob([])
}

export class FakeDirectoryHandle {
  readonly dirs = new Map<string, FakeDirectoryHandle>()
  readonly files = new Map<string, FakeFileHandle>()

  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const existing = this.dirs.get(name)
    if (existing) return existing
    if (!options?.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' })
    const dir = new FakeDirectoryHandle()
    this.dirs.set(name, dir)
    return dir
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    const existing = this.files.get(name)
    if (existing) return existing
    if (!options?.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' })
    const file = new FakeFileHandle(name)
    this.files.set(name, file)
    return file
  }

  async removeEntry(name: string, _options?: { recursive?: boolean }) {
    if (this.files.delete(name)) return
    if (this.dirs.delete(name)) return
    throw Object.assign(new Error('not found'), { name: 'NotFoundError' })
  }
}

export function installFakeOpfs(): FakeDirectoryHandle {
  const root = new FakeDirectoryHandle()
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => root },
  })
  return root
}
