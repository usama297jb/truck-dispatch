# End-to-end check of the Developer panel builder and shared sign-in.
# Needs the app running locally (backend :8000, frontend :5173) and the default dev admin (admin/admin123).
# Run: pip install playwright && python -m playwright install chromium && python tests/e2e_panels.py
import json, sys
from playwright.sync_api import sync_playwright
BASE = 'http://localhost:5173'
res = {}
def api(page, method, path, body=None):
    return page.evaluate('''async ([m,p,b]) => { const t = JSON.parse(sessionStorage.getItem('dd_session')||'null'); const r = await fetch(p, {method:m, headers:{'Content-Type':'application/json', Authorization:'Bearer '+(t&&t.token)}, body: b?JSON.stringify(b):undefined}); return {status:r.status, body: await r.json().catch(()=>null)}; }''', [method, path, body])
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={'width':1500,'height':950})
    errors = []; page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(BASE + '/#panels'); page.wait_for_timeout(1500)
    page.locator('input').first.fill('admin'); page.locator('input[type=password]').fill('admin123')
    page.get_by_role('button', name='Sign in').click(); page.wait_for_timeout(2500)
    res['developer_tabs'] = all(page.get_by_role('button', name=n).count() > 0 for n in ['Broker','Carrier','Dispatcher','Sales','Users'])
    page.get_by_role('button', name='Broker').first.click(); page.wait_for_timeout(2500)
    before = [x['widget'] for x in api(page,'GET','/api/panels/broker/layout')['body']['items']]
    res['before'] = before
    items = page.locator('[draggable=true]:not(:has(button))')
    res['canvas_items_dom'] = items.count()
    if items.count() >= 2:
        items.nth(items.count()-1).drag_to(items.nth(0)); page.wait_for_timeout(800)
    palette = page.locator('[draggable=true]:has(button)')
    res['palette_dom'] = palette.count()
    if palette.count() > 0 and items.count() > 0:
        palette.nth(0).drag_to(items.nth(0)); page.wait_for_timeout(800)
    res['unsaved_shown'] = page.get_by_text('Unsaved changes').count() > 0
    page.get_by_role('button', name='Save').first.click(); page.wait_for_timeout(1500)
    after = [x['widget'] for x in api(page,'GET','/api/panels/broker/layout')['body']['items']]
    res['after'] = after
    res['reordered'] = len(before) >= 2 and before[-1] in after[:2]
    res['added'] = len(after) == len(before) + 1
    page.screenshot(path='/tmp/builder.png', full_page=True)
    res['reset'] = api(page,'POST','/api/panels/broker/reset')['status']
    for tab, needle in [('Notes','Team Notes'), ('Sales Assist','Sales Assist'), ('Live','Dispatch Desk')]:
        page.get_by_role('button', name=tab, exact=True).last.click(); page.wait_for_timeout(2000)
        res['sso_'+tab] = page.locator('input[type=password]').count() == 0
    page.screenshot(path='/tmp/live_after_sso.png', full_page=True)
    res['page_errors'] = errors[:5]
    b.close()
print(json.dumps(res, indent=1))
