// Which files the reel-media: protocol serves and drag-out hands to the OS (main/inside-folder.ts).
import { describe, expect, it } from 'vitest'
import { isInsideFolder, isLocalAbsolutePath, isStrictlyInsideFolder } from '../src/main/inside-folder'

describe('isInsideFolder', () => {
  const root = 'C:\\Users\\Zoë\\Documents\\Reel Editor'

  it('on Windows, accepts the same folder in any letter case or slash style, as NTFS does', () => {
    expect(isInsideFolder('c:\\users\\zoë\\documents\\reel editor\\Projects\\a\\export.mp4', root, 'win32')).toBe(true)
    expect(isInsideFolder('C:/Users/Zoë/Documents/Reel Editor/Projects/a/export.mp4', root, 'win32')).toBe(true)
    expect(isInsideFolder('C:\\USERS\\ZOË\\DOCUMENTS\\REEL EDITOR', root, 'win32')).toBe(true)
  })

  it('on Windows, still refuses a sibling with the same prefix and a path that climbs out', () => {
    expect(isInsideFolder('C:\\Users\\Zoë\\Documents\\Reel EditorEvil\\a.mp4', root, 'win32')).toBe(false)
    expect(isInsideFolder('c:\\users\\zoë\\documents\\reel editor evil\\a.mp4', root, 'win32')).toBe(false)
    expect(isInsideFolder('C:\\Users\\Zoë\\Documents\\Reel Editor\\..\\secret.txt', root, 'win32')).toBe(false)
    expect(isInsideFolder('D:\\Users\\Zoë\\Documents\\Reel Editor\\a.mp4', root, 'win32')).toBe(false)
  })

  it('elsewhere, letter case still counts', () => {
    expect(isInsideFolder('/Users/zoe/Reel Editor/a.mp4', '/Users/zoe/Reel Editor', 'darwin')).toBe(true)
    expect(isInsideFolder('/users/zoe/reel editor/a.mp4', '/Users/zoe/Reel Editor', 'linux')).toBe(false)
    expect(isInsideFolder('/Users/zoe/Reel Editor/../x', '/Users/zoe/Reel Editor', 'linux')).toBe(false)
  })
})

describe('isStrictlyInsideFolder', () => {
  const root = 'C:\\Users\\Zoë\\Documents\\Reel Editor'

  it('on Windows, refuses the root folder itself in any letter case, so drag-out never hands over the whole library', () => {
    expect(isStrictlyInsideFolder('c:\\users\\zoë\\documents\\reel editor', root, 'win32')).toBe(false)
    expect(isStrictlyInsideFolder('C:/Users/Zoë/Documents/Reel Editor/', root, 'win32')).toBe(false)
    expect(isStrictlyInsideFolder('c:\\users\\zoë\\documents\\reel editor\\Projects\\a\\export.mp4', root, 'win32')).toBe(true)
  })
})

describe('isLocalAbsolutePath', () => {
  it('accepts local drives, spaces, accents and macOS aliases', () => {
    for (const file of ['C:\\Users\\Zoë\\Archive 2\\file.mp4', 'd:/Videos/Con calma - Version 1.mp4', 'C:/']) {
      expect(isLocalAbsolutePath(file, 'win32')).toBe(true)
    }
    expect(isLocalAbsolutePath('/tmp/My project/鏡.mp4', 'darwin')).toBe(true)
    expect(isLocalAbsolutePath('/var/folders/a', 'darwin')).toBe(true)
  })

  it('refuses network shares, devices, streams, malformed input and traversal before disk access', () => {
    for (const value of [undefined, null, 2, '', 'movie.mp4', 'http://example.invalid/test.mp4', '//server/clip.mp4',
      '\\\\server\\share\\clip.mp4', '\\\\?\\C:\\clip.mp4', '\\/server/clip.mp4', 'C:/folder/../file', '/tmp/../file']) {
      expect(isLocalAbsolutePath(value, 'win32')).toBe(false)
      expect(isLocalAbsolutePath(value, 'darwin')).toBe(false)
    }
    for (const value of ['C:local.mov', '\\music.mp3', 'C:\\clip.mp4:notes', 'C:/NUL.mp4', 'D:/COM1', 'C:/a/b. ', 'C:/a\0.mp4']) {
      expect(isLocalAbsolutePath(value, 'win32')).toBe(false)
    }
  })
})
