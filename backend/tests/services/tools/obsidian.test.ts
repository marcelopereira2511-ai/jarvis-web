jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  readdirSync: jest.fn().mockReturnValue(['note1.md', 'note2.md', 'subfolder/note3.md']),
  readFileSync: jest.fn().mockReturnValue('# Test Note\nThis is test content about jarvis.'),
  writeFileSync: jest.fn(),
}))

jest.mock('openai', () => {
  return jest.fn().mockImplementation(() => ({
    chat: {
      completions: {
        create: jest.fn().mockResolvedValue({
          choices: [{ message: { content: '# Generated Note\nContent here.' } }],
        }),
      },
    },
  }))
})

import { runObsidian } from '../../../src/services/tools/obsidian'
import { writeFileSync } from 'fs'

describe('runObsidian', () => {
  test('lists vault files', async () => {
    const result = await runObsidian('list all notes', 'en')
    expect(result.model).toBe('mcp_obsidian')
    expect(result.text).toContain('note(s) found')
    expect(result.text).toContain('note1.md')
  })

  test('reads a note by name', async () => {
    const result = await runObsidian('read note note1', 'en')
    expect(result.text).toContain('Test Note')
    expect(result.text).toContain('test content')
  })

  test('searches notes by content', async () => {
    const result = await runObsidian('pesquisa jarvis', 'pt')
    expect(result.text).toContain('jarvis')
    expect(result.text).toContain('note(s)')
  })

  test('saves a new note (write op)', async () => {
    const result = await runObsidian('escreve nota meeting com conteudo reuniao', 'pt')
    expect(writeFileSync).toHaveBeenCalled()
    expect(result.text).toContain('saved to Obsidian vault')
  })

  test('throws when OBSIDIAN_VAULT_PATH not set', async () => {
    const saved = process.env.OBSIDIAN_VAULT_PATH
    delete process.env.OBSIDIAN_VAULT_PATH
    await expect(runObsidian('list notes', 'en')).rejects.toThrow('OBSIDIAN_VAULT_PATH not configured')
    process.env.OBSIDIAN_VAULT_PATH = saved
  })
})

describe('usage reporting (no invented tokens)', () => {
  test.each([
    ['list all notes', 'en'],
    ['read note note1', 'en'],
    ['pesquisa jarvis', 'pt'],
  ])('"%s" reports 0 tokens — no model call happened', async (request, language) => {
    const result = await runObsidian(request, language)
    expect(result.inputTokens).toBe(0)
    expect(result.outputTokens).toBe(0)
  })
})
