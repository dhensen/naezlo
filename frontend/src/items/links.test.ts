import { expect, test } from 'vitest'

import { agentPrompt, itemShortPath, itemUrl, linkedItemPath } from './links'

const ID = '0190a000-0000-7000-8000-0000000000aa'

test('the short link of an item is /i/<id> on the app address', () => {
  expect(itemShortPath(ID)).toBe(`/i/${ID}`)
  expect(itemUrl('https://todos.example.com', ID)).toBe(`https://todos.example.com/i/${ID}`)
  expect(itemUrl('https://todos.example.com/', ID)).toBe(`https://todos.example.com/i/${ID}`)
})

test('the long form is the list page with the item in the query', () => {
  expect(linkedItemPath('acme', 'list-1', ID)).toBe(`/o/acme/l/list-1?item=${ID}`)
})

test('the prompt for an agent names the item, its link, the server and the tools', () => {
  const prompt = agentPrompt({ id: ID, title: 'Fix the login' }, `https://todos.example.com/i/${ID}`, 'naezlo', 'Naezlo')

  expect(prompt).toBe(
    `Work on this Naezlo item: "Fix the login" (https://todos.example.com/i/${ID}, item id ${ID}).\n` +
      'Use the naezlo MCP server: call claim_item with this item id, then get_item for its notes and comments. ' +
      'Do the work. Record progress, findings and questions with add_comment; if something is unclear, ask in a ' +
      'comment and stop. When it is done, call complete_item with a comment that says how you know it is done.',
  )
})

test('the prompt uses the server name of the setup instructions by default', () => {
  expect(agentPrompt({ id: ID, title: 'X' }, 'u')).toContain('Use the naezlo MCP server')
})
