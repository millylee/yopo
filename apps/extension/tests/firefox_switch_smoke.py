# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""Exercise large toolbar switches in temporary Firefox MV2 and MV3 profiles.

Set YOPO_TEST_FIREFOX and YOPO_GECKODRIVER as in firefox_smoke.py. The helper
removes nativeMessaging from the temporary XPI and mocks only the transport.
All bookmark IDs, folders, separators, moves and ordering come from Firefox.
"""

from pathlib import Path
import tempfile
from unittest.mock import patch

import firefox_smoke


POPUP_TEST = """
(async () => {
  const toolbar = 'toolbar_____'
  const check = (pass, reason) => { if (!pass) throw Error(reason) }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const query = selector => document.querySelector(selector)
  async function wait(selector) {
    for (let i = 0; i < 300; i++) {
      const error = query('#error:not([hidden])')
      if (error) throw Error(error.innerText)
      if (query('#loading[hidden]') && query(selector)) return query(selector)
      await new Promise(resolve => setTimeout(resolve, 40))
    }
    throw Error('Timed out waiting for ' + selector)
  }

  // Compare ordered descendants, including the native IDs of folders and
  // separators. A re-created subtree would look the same but fail this check.
  const shape = n => [n.id, n.type, n.title, n.url, n.children?.map(shape)]
  async function children(id) {
    const [folder] = await browser.bookmarks.getSubTree(id)
    return folder.children.map(shape)
  }
  const add = fields => browser.bookmarks.create({parentId:toolbar,...fields})
  await wait('#preview')
  await add({title:'Fixed',url:'https://fixed.example.test/'})
  const separator = await add({type:'separator'})
  const pins = await children(toolbar)
  check(pins.at(-1)[0] === separator.id && pins.at(-1)[1] === 'separator', 'Missing separator')
  const ids = []
  for (let i = 0; i < 48; i++) {
    const title = 'Work ' + i
    if (i % 12 === 0) {
      const folder = await add({title})
      ids.push(folder.id)
      const nested = await add({parentId:folder.id,title:'Nested'})
      await add({parentId:nested.id,title:'Leaf',url:'https://example.test/leaf'})
      await add({parentId:folder.id,title:'Next',url:'https://example.test/next'})
    } else {
      ids.push((await add({title,url:'https://example.test/' + i})).id)
    }
  }
  const before = await children(toolbar)
  const movable = before.slice(pins.length)
  check(same(movable.map(n => n[0]), ids), 'Unexpected toolbar before binding')
  query('#preview').click()
  await wait('#setup')
  const box = id => query('#entries input[value="' + id + '"]')
  check(box(separator.id)?.disabled, 'Firefox separator was selectable')
  for (const id of ids) {
    check(box(id) && !box(id).disabled, 'Cannot select work item ' + id)
    box(id).click()
  }
  check(query('#bind').disabled, 'Firefox consent missing')
  query('#allow-firefox').click()
  const bind = await wait('#bind:enabled')
  bind.click()
  const active = name => '#spaces button[title="' + name + '"][aria-pressed=true]'
  await wait(active('Work'))
  const {binding,revision} = await browser.storage.local.get(['binding','revision'])
  const store = id => binding.spaces.find(s => s.id === id).folder
  const home = await children(store('home'))
  check(home.length === 1 && home[0][2] === 'NAS', 'Expected the Home fixture')
  check(same(await children(toolbar), before), 'Binding changed the toolbar')
  for (const name of ['Home', 'Work', 'Home', 'Work']) {
    query('#spaces button[title="' + name + '"]').click()
    await wait(active(name))
    const {result:status} = await browser.runtime.sendMessage({cmd:'status'})
    check(status.active === name.toLowerCase() && !status.job && !status.pending &&
      !status.problem && !status.paused && !status.missing.length, 'Incomplete switch to ' + name)
    const away = name === 'Home'
    check(same(await children(toolbar), away ? [...pins,...home] : before), name + ' toolbar changed')
    check(same(await children(store('work')), away ? movable : []), 'Work order or hierarchy changed')
    check(same(await children(store('home')), away ? [] : home), 'Home identity changed')
    check((await browser.storage.local.get('revision')).revision === revision, 'Switch echoed to host')
  }
  return 'PASS'
})().catch(error=>String(error)).then(result=>browser.tabs.create({
  url:CALLBACK + '?result=' + encodeURIComponent(result)
}))
"""


if __name__ == "__main__":
    firefox_smoke.SCRATCH.mkdir(exist_ok=True, parents=True)
    with patch.object(firefox_smoke, "POPUP_TEST", POPUP_TEST):
        for version in (2, 3):
            with tempfile.TemporaryDirectory(dir=firefox_smoke.SCRATCH) as directory:
                firefox_smoke.exercise(Path(directory).resolve(), version)
                print(f"PASS: Firefox MV{version}, 48 movable roots, separator, two ordered round trips")
