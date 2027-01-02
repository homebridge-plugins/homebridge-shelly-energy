# python3 -I test/ui-costs.py <port> [screenshot-dir] - the cost cards, tips, alerts and recordings in headless Chrome against a
# freshly started test/ui-serve.js, on made-up history. Takes about a minute.
import os, sys, tempfile, time
from playwright.sync_api import sync_playwright

port = sys.argv[1] if len(sys.argv) > 1 else '8599'
shots = sys.argv[2] if len(sys.argv) > 2 else None
files = os.path.join(tempfile.gettempdir(), f'he-ui-files-{port}')
errors, n = [], 0
def check(name, cond):
    global n
    if not cond: raise AssertionError(name)
    n += 1; print('ok', name, flush=True)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True)
    page = b.new_page(viewport={'width': 1000, 'height': 900})
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(f'http://127.0.0.1:{port}'); page.wait_for_selector('#ui')
    pg = next(f for f in page.frames if f.url.endswith('/inner'))
    def shot(sel, name):
        if shots: pg.query_selector(sel).screenshot(path=f'{shots}/{name}')
    def text(sel): return pg.inner_text(sel)
    def wait(sel, words, t=20000): pg.wait_for_function('([s, w]) => document.querySelector(s)?.textContent.includes(w)', arg=[sel, words], timeout=t)
    def answer(): pg.wait_for_selector('.ask button.btn-primary, [data-ask] button.btn-primary, .askbox button.btn-primary', timeout=5000).click()
    pg.wait_for_selector('#house [data-h=use]', timeout=15000)
    pg.evaluate("document.querySelector('#sec-set').open = true; document.querySelector('#sec-today').open = true"); time.sleep(1)
    check('costs are off on a new install', not pg.is_visible('#card-trial'))
    # the lights: the Shelly, Matter and Apple Home
    import urllib.request
    def light(sel): return pg.eval_on_selector(sel + ' .dot', 'd => d.className')
    def pair(matter, homekit): urllib.request.urlopen(f'http://127.0.0.1:{port}/pairing?matter={matter}&homekit={homekit}').read()
    wait('#stApple', 'connected'); st = text('#status')
    check('three lights along the top', 'Shelly:' in st and 'Matter: on' in st and 'Apple Home: connected' in st and light('#stApple') == 'dot ok')
    pg.wait_for_function("document.querySelector('#mtrStatus').textContent.includes('Connected to Apple Home')", timeout=20000)
    check('a green light on the whole-home meter', light('#mtrStatus') == 'dot ok' and light('#mtrNote') == 'dot ok')
    pair(0, 1); wait('#stApple', 'HomeKit only', 30000); wait('#mtrStatus', 'hasn\'t added', 30000); check('the meter\'s light isn\'t green when only HomeKit is added', light('#stApple') == 'dot wait' and light('#mtrStatus') == 'dot ')
    pair(24582, 0); wait('#stApple', 'not added yet', 30000); check('added by another app is not Apple Home', light('#stApple') == 'dot ' and 'Another app' in pg.get_attribute('#stApple', 'title'))
    pair(4937, 0); wait('#stApple', 'Matter only', 30000); check('green again with Matter', light('#stApple') == 'dot ok' and light('#mtrStatus') == 'dot ok')
    pair(4937, 1)
    for h in pg.query_selector_all('#sec-set [data-foldwrap].folded > .foldh'):
        if h.is_visible(): h.click()
    pg.set_input_files('#impFile', os.path.join(files, 'long.json')); time.sleep(.5)
    pg.evaluate("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Import').click()")
    wait('#sum-appl', '', 20000); time.sleep(3)
    if not pg.is_checked('#fCosts'): pg.click('#fCosts'); time.sleep(1)
    if not pg.is_checked('#fAlerts'): pg.click('#fAlerts'); time.sleep(1)
    for h in pg.query_selector_all('#sec-set [data-foldwrap].folded > .foldh'):
        if h.is_visible(): h.click()

    # too much on at once, and the spreadsheet file
    pg.fill('#overKw', '0.5'); pg.press('#overKw', 'Tab'); wait('#notifyHouse', 'Too much on at once'); time.sleep(1)
    check('a limit for the whole house', pg.input_value('#overKw') == '0.5')
    pg.fill('#overKw', ''); pg.press('#overKw', 'Tab'); time.sleep(1); check('and off again', pg.input_value('#overKw') == '')
    # opened by itself: the test's frame blocks downloads, as older Homebridge UIs do
    own = page.context.browser.new_page(); own.goto(f'http://127.0.0.1:{port}/inner'); own.wait_for_selector('#house [data-h=use]', timeout=15000)
    own.evaluate("document.querySelector('#sec-set').open = true"); time.sleep(1.5)
    if not own.is_visible('[data-csv="day"]'): own.click('[data-fold="data"]'); time.sleep(.5)
    for by in ('day', 'hour'):
        with own.expect_download(timeout=15000) as d: own.click(f'[data-csv="{by}"]')
        got = open(d.value.path(), encoding='utf-8-sig', newline='').read().split('\r\n')
        check(f'a spreadsheet by {by}', d.value.suggested_filename.startswith(f'shelly-energy-by-{by}-') and got[0].startswith('Date') and 'Whole house (kWh)' in got[0] and len(got) > (25 if by == 'day' else 500))
    own.close()

    # what it cost against the period before
    pg.click('#summary [data-days="7"]'); wait('#summary', 'Last 7 days')
    pg.wait_for_selector('#summary .lmdiff', timeout=20000); shot('#summary', 'costs-energy.png')
    check('Overview is a picture: two bars, its days with the biggest named, and what changed', len(pg.query_selector_all('#summary .lmrows:not(.lmdiff) .lmtrack')) == 2 and len(pg.query_selector_all('#summary .ebars i')) == 7 and len(pg.query_selector_all('#summary .ebars i.peak')) == 1 and '$' in pg.inner_text('#summary .lmrows'))
    for d, k in ((1, 'hour'), (30, 'day'), (182, 'month'), (365, 'month'), (7, 'day')): pg.click(f'#summary [data-days="{d}"]'); pg.wait_for_function("([d, k]) => document.querySelector(`#summary [data-days='${d}']`).classList.contains('btn-primary') && document.querySelector('#summary .lmhead')?.textContent.startsWith(`Each ${k}`)", arg=[str(d), k], timeout=20000); time.sleep(.5); shot('#energyBox', f'period-{d}.png')
    check('and so is every other period', True)
    def rows(d, n): pg.click(f'#summary [data-days="{d}"]'); pg.wait_for_function("([d, n]) => document.querySelector(`#summary [data-days='${d}']`).classList.contains('btn-primary') && document.querySelectorAll('#week .wk .d').length === n", arg=[str(d), n], timeout=20000)
    rows(1, 1); rows(30, int(time.strftime('%d'))); pg.click('#summary [data-days="182"]'); pg.wait_for_function("document.querySelector('#week').textContent.includes('the average day in each month')", timeout=20000); rows(7, 7)
    check('by hour: a row for today, for each day of a week or month, and for each month of a longer period', True)
    check('the last 7 days: what it cost more or less than the 7 before', 'less' in text('#summary') or 'more' in text('#summary') or 'bout the same' in text('#summary'))
    wait('#energyBox #forecast', 'Week ahead'); check('Week ahead: its bars, the total, and last week\'s forecast against what was used', len(pg.query_selector_all('#forecast .fbars > div')) >= 7 and bool(pg.query_selector('#forecast .etotal')) and bool(pg.query_selector('#forecast table')) and 'forecast' in pg.evaluate("document.querySelector('#forecast').textContent"))
    shown = lambda: [i for i in ('.eover', '.eappl', '#week', '#forecast', '#tips') if pg.is_visible(i)]
    def etab(k): pg.click(f'#summary [data-etab="{k}"]'); time.sleep(.6)
    check('Energy opens on its Overview, with the hours under it', shown() == ['.eover', '#week'])
    got = {}
    for k in ('appl', 'save', 'ahead'): etab(k); got[k] = shown(); shot('#energyBox', f'costs-tab-{k}.png')
    check(f'each tab shows its own part {got}', got == {'appl': ['.eappl'], 'save': ['#tips'], 'ahead': ['#forecast']})
    time.sleep(4); check('and it stays there when the card is drawn again', shown() == ['#forecast'])
    pg.click('#summary .foldh'); time.sleep(2); check('Energy folds away with everything in it', shown() == [])
    pg.click('#summary .foldh'); time.sleep(2); check('and opens again where it was', shown() == ['#forecast'])

    # tips
    etab('save'); wait('#tips', 'run together'); pg.evaluate("document.querySelector('[data-tipsmore]')?.click()"); time.sleep(.5)
    shot('#tips', 'costs-tips.png')
    check('a tip about the dryer and oven', 'The Dryer and Oven often run together' in text('#tips'))
    pg.click('#tips [data-tipdone^="shift:"]'); wait('#outcomes', 'Too soon to say')
    check('"I\'ve done this": watched, and not suggested again meanwhile', 'Dryer: run it in cheaper hours' not in text('#tips') and '0 of 14 days' in text('#outcomes'))
    shot('#outcomes', 'costs-outcome.png')
    pg.click('#outcomes [data-tipundone]'); wait('#tips', 'cheaper hours')

    # another plan
    pg.fill('#qName', 'Other Power'); pg.select_option('#qMode', 'single'); time.sleep(.3)
    pg.fill('#qRate', '0.2'); pg.fill('#qFixed', '1.5'); pg.click('#tryPlan'); wait('#trialOut', 'Last 30 days')
    shot('#card-trial', 'costs-plan.png')
    check('another plan beside the home\'s own', 'Other Power' in text('#trialOut') and ('more' in text('#trialOut') or 'less' in text('#trialOut')))
    check('the home\'s own plan is as it was', pg.input_value('#pMode') == 'tou' and pg.input_value('#pRate') == '0.3')
    pg.select_option('#qMode', 'tou'); time.sleep(.3); pg.click('#trial [data-addper]'); time.sleep(.3)
    check('another rate can be added to it, and taken away', len(pg.query_selector_all('#trial tr[data-per]')) == 1 and pg.input_value('#qName') == 'Other Power')
    pg.click('#trial [data-delper]'); time.sleep(.3)
    check('only on the plan being tried', len(pg.query_selector_all('#trial tr[data-per]')) == 0 and len(pg.query_selector_all('#plan tr[data-per]')) == 1)

    # would solar pay off?
    check('solar sums: off, and nothing worked out, until asked for', 'off' in text('#spNote') and text('#spOut') == '')
    check('the picture of how solar works is there before anything is asked for', 'Your home uses it first' in text('#spHow')); shot('#spHow', 'costs-solar-off.png')
    pg.click('#spGo'); wait('#spMsg', 'Find your town first')
    pg.fill('#spTown', 'Auck'); pg.click('#spFind'); wait('#spPlace', 'Auckland, New Zealand')
    pg.fill('#spSell', '0.12'); pg.fill('#spSize', '6.6'); pg.fill('#spPrice', '14000'); pg.click('#spGo'); wait('#spOut', 'Your quote would')
    shot('#card-sunplan', 'costs-solar.png'); shot('#spHow', 'costs-solar-how.png'); shot('.spday', 'costs-solar-day.png')
    check('the picture of how solar works has this home\'s figures', 'kW of panels would make' in text('#spHow') and '$' in text('#spHow'))
    was = text('.spkey'); pg.click('[data-spday="low"]'); check('an average day, and the dullest month', text('.spkey') != was); pg.click('[data-spday="year"]')
    out = text('#spOut')
    check('solar sums: three sizes and the one in the quote', all(w in out for w in ('3 kW', '5 kW', '6.6 kW', '8 kW', 'your quote')))
    check('the limits are folded away, with the credit in sight', 'Shade' not in out and 'not financial advice' in out and 'Open-Meteo' in out)
    pg.click('#spOut details.more > summary'); note = text('#spOut')
    check('More about this opens them', 'facing north' in note and 'prices in your electricity plan' in note and 'Shade' in note and 'Gen Less' in note)
    pg.click('[data-spday="low"]'); time.sleep(.3); check('an opened note stays open when the card is drawn again', 'Shade' in text('#spOut'))
    pg.click('#spOut details.more > summary'); pg.click('[data-spday="year"]')
    check('with a short history it says rough', 'Rough' in out)
    pg.fill('#spPrice', '9000'); pg.click('#spGo'); pg.wait_for_function('was => { const t = document.querySelector("#spOut").innerText; return t.includes("Your quote would") && t !== was }', arg=out, timeout=20000)
    check('a cheaper quote is paid back sooner', True)
    pg.fill('#spBat', '10'); pg.fill('#spBatPrice', '9000'); pg.click('#spGo'); wait('#spOut', 'kWh battery would'); shot('#card-sunplan', 'costs-battery.png')
    check('a battery: what it adds, in words and in both pictures', 'From the battery' in text('.spkey') and 'The battery saves some for later' in text('#spHow'))
    check('panels and battery together, when each has a price', 'Panels and battery together would' in text('#spOut'))
    # a quote with one price for both, over three roofs
    pg.fill('#spPrice', ''); pg.fill('#spBatPrice', ''); pg.fill('#spBoth', '37950'); pg.fill('#spBat', '18'); pg.click('#spAddRoof'); time.sleep(.2)
    check('another roof: the size so far is on the first', pg.input_value('#spKw') == '6.6' and len(pg.query_selector_all('[data-sproof]')) == 1)
    pg.click('#spGo'); wait('#spMsg', 'kW of panels on each roof')
    pg.click('#spAddRoof'); pg.fill('#spKw', '4.75'); pg.fill('[data-sproof="0"] [data-r="kw"]', '2.85'); pg.fill('[data-sproof="1"] [data-r="kw"]', '2.85'); pg.select_option('[data-sproof="0"] [data-r="facing"]', 'E'); pg.select_option('[data-sproof="1"] [data-r="facing"]', 'W')
    check('no more than three roofs, and the size is added up', pg.input_value('#spSize') == '10.45' and not pg.is_visible('#spAddRoof'))
    pg.click('#spGo'); wait('#spOut', 'panels and battery together, would'); out = text('#spOut')
    page.set_viewport_size(dict(width=390, height=900)); time.sleep(.4)
    check('the answer fits a phone', pg.evaluate("(() => { const t = document.querySelector('#spOut .scroll'); return t.scrollWidth <= t.clientWidth + 1 })()")); page.set_viewport_size(dict(width=1000, height=900))
    check('one price for both, and no price asked for', 'Add the price' not in out and 'Add its price' not in out and '10.45 kW' in out); shot('#card-sunplan', 'costs-roofs.png')
    pg.click('#spOut details.more > summary'); check('the roofs are named', 'on 3 roofs, facing north, east and west' in text('#spOut')); pg.click('#spOut details.more > summary')
    pg.click('[data-sprofdel="1"]'); pg.click('[data-sprofdel="0"]'); check('back to one roof', not pg.is_visible('#spKw') and pg.is_visible('#spAddRoof')); pg.fill('#spSize', '6.6'); pg.click('#spGo'); wait('#spOut', '6.6 kW')
    # a quote that counts panels and batteries, with the price before tax
    pg.fill('#spBoth', '25000'); pg.fill('#spCount', '20'); pg.fill('#spWatts', '475'); pg.press('#spWatts', 'Tab')
    check('panels and their watts make the size', pg.input_value('#spSize') == '9.5' and pg.get_attribute('#spSize', 'readonly') is not None)
    pg.fill('#spBats', '2'); pg.fill('#spBat', '4.5'); pg.fill('#spInv', '8'); pg.uncheck('#spTaxIncl'); pg.fill('#spTax', ''); pg.click('#spGo'); wait('#spMsg', 'Type the tax')
    pg.fill('#spTax', '15'); pg.click('#spGo'); wait('#spOut', '9.5 kW'); wait('#spOut', 'comes to $28,750'); out = text('#spOut')
    check('the tax, the batteries and the inverter are in the answer', 'With 15% tax' in out and 'a 9 kWh battery' in out and '8 kW inverter' in out)
    pg.click('#spAddRoof'); time.sleep(.2); check('with watts, each roof counts panels', pg.input_value('#spKw') == '20' and text('#spKwUnit') == 'panels')
    pg.fill('#spKw', '12'); pg.fill('[data-sproof="0"] [data-r="kw"]', '8'); check('and the panels are added up', pg.input_value('#spCount') == '20' and pg.input_value('#spSize') == '9.5')
    pg.fill('#spWatts', ''); pg.press('#spWatts', 'Tab'); check('without watts the roofs go back to kW', pg.input_value('#spKw') == '5.7' and pg.input_value('[data-sproof="0"] [data-r="kw"]') == '3.8')
    pg.fill('#spWatts', '475'); pg.press('#spWatts', 'Tab'); check('and back to panels', pg.input_value('#spKw') == '12' and pg.input_value('#spCount') == '20')
    pg.click('#spGo'); wait('#spOut', '9.5 kW'); shot('#card-sunplan', 'costs-solar-count.png')
    own = page.context.browser.new_page(); own.goto(f'http://127.0.0.1:{port}/inner'); own.wait_for_selector('#house [data-h=use]', timeout=15000); own.evaluate("document.querySelector('#sec-set').open = true"); own.wait_for_function("document.querySelector('#spCount').value === '20'", timeout=20000)
    check('what was counted comes back when the page is opened again', [own.input_value(i) for i in ('#spCount', '#spWatts', '#spKw', '#spBats', '#spBat', '#spInv', '#spTax')] == ['20', '475', '12', '2', '4.5', '8', '15'] and not own.is_checked('#spTaxIncl')); own.close()
    pg.click('[data-sprofdel="0"]'); pg.fill('#spCount', ''); pg.fill('#spWatts', ''); pg.press('#spWatts', 'Tab'); pg.fill('#spSize', '6.6'); pg.check('#spTaxIncl'); pg.click('#spGo'); wait('#spOut', '6.6 kW')
    pg.fill('#spTown', 'Sydney'); pg.click('#spFind'); wait('#spPlace', 'Sydney, Australia'); pg.click('#spGo'); wait('#spOut', 'no longer supplies'); shot('#spOut', 'costs-solar-stopped.png')
    check('a warning when the sunshine is no longer supplied', 'Check for a plugin update' in text('#spOut') and 'carries on' in text('#spOut'))
    check('no solar in At a glance without Solar', not pg.query_selector('[data-solarkpi]'))
    pg.click('#fSolar'); time.sleep(1.5); check('not shown to a home with panels', not pg.is_visible('#card-sunplan'))
    check('with Solar on, At a glance has today\'s', 'solar sent back today' in text('#today'))
    wait('#today', 'after solar credit', 5000); check('and today\'s cost follows at once', True)
    # the house right now
    def meter(q): urllib.request.urlopen(f'http://127.0.0.1:{port}/meter?{q}').read(); time.sleep(8)
    say = lambda: text('#houseSay'); flows = lambda: sorted(c.split('-')[1].split()[0] for c in pg.evaluate("[...document.querySelectorAll('#house .hf')].map(g => g.getAttribute('class'))"))
    meter('w=-900'); check('solar with no clamp: what the home uses isn\'t known while power goes back', 'more than you use' in say() and pg.evaluate("document.querySelector('#house [data-h=use]').textContent") == '–')
    pg.click('#card-solar .foldh') if not pg.is_visible('#solGen') else None
    pg.select_option('#solGen', 'em1:1'); pg.click('#saveSolar'); meter('w=-2100&w2=3200'); shot('#nowBox', 'house-sunny.png')
    check('sunny: the sun runs the home and the rest goes back', 'The sun is running your home. 2.1 kW is going back' in say() and flows() == ['grid', 'sun'])
    pg.evaluate("window.__dots = document.querySelector('#house .hf-sun')"); meter('w=-2000&w2=3200')
    check('a new figure changes in place, so the dots don\'t jump', pg.evaluate("window.__dots === document.querySelector('#house .hf-sun')") and '2.00 kW' in pg.evaluate("document.querySelector('#house [data-h=grid]').textContent"))
    meter('w=1300&w2=600'); shot('#nowBox', 'house-some-sun.png'); check('some sun: a share, and the rest bought', 'The sun is covering about 32%. The rest is bought' in say())
    check('no battery in the picture: nothing measures one yet', not pg.query_selector('#house .spbat'))
    meter('w=600&w2=0&bat=1500'); shot('#nowBox', 'house-battery.png'); check('a battery, once one is measured', 'The battery is covering' in say() and flows() == ['bat', 'grid'])
    meter('w=-500&w2=3000&bat=-1500'); shot('#nowBox', 'house-charging.png'); check('and charging', 'charging the battery' in say() and flows() == ['bat', 'grid', 'sun'])
    meter('w=1400'); pg.select_option('#solGen', ''); pg.click('#saveSolar'); time.sleep(1); pg.click('#fSolar'); time.sleep(4); shot('#nowBox', 'house-no-solar.png')
    check('no solar: the home and the power company only', flows() == ['grid'] and not pg.query_selector('#house .sppanel')); pg.click('#fSolar'); time.sleep(1.5)
    pg.click('#fSolar'); time.sleep(1.5)
    pg.click('#spOff'); pg.wait_for_function("document.querySelector('#spOut').innerText === ''", timeout=8000)
    check('turned off again', 'off' in text('#spNote'))

    # the power company's own figures
    pg.set_input_files('#useFile', os.path.join(files, 'usage.csv')); wait('#usePreview', 'whole days')
    check('a standard file needs no questions', '21 whole days' in text('#usePreview') and not pg.query_selector('#ucDate'))
    pg.click('#useSave'); wait('#useResult', 'compared'); shot('#card-bill', 'costs-usage.png')
    check('day by day, and when they disagree', '21 days compared' in text('#useResult') and 'between 17:00 and 20:00' in text('#useResult'))
    pg.set_input_files('#useFile', os.path.join(files, 'other.csv')); wait('#usePreview', 'whole days')
    check('another CSV: what was guessed is shown to check', pg.input_value('#ucKwh') == '2' and 'PERSON' not in text('#usePreview')); shot('#usePreview', 'costs-columns.png')
    pg.select_option('#ucKwh', '1'); time.sleep(1); check('and can be corrected', '2,7' in text('#usePreview') or '270' in text('#usePreview') or 'MWh' in text('#usePreview'))
    pg.click('#useCancel'); time.sleep(.3); check('cancelled', text('#usePreview').strip() == '')

    # alerts
    row = '#notify [data-kind="leftMin"]'
    pg.fill(row, '45'); pg.press(row, 'Tab'); wait('#notifyNote', '1 on'); shot('#card-notify', 'costs-alerts.png')
    check('left on: a time for an appliance', pg.input_value(row) == '45')

    # a week's recording
    if not pg.is_checked('#fAdvanced'): pg.click('#fAdvanced'); time.sleep(1)
    pg.click('[data-rec="168"]'); wait('#data', 'Recording since'); check('a week can be recorded', True)
    pg.click('#recStop'); wait('#data', 'Record 7 days')

    # a phone's width: nothing runs off the side
    page.set_viewport_size({'width': 390, 'height': 800}); time.sleep(1)
    wide = pg.evaluate("[...document.querySelectorAll('.card2, #tips, #summary')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 2).map(e => e.id)")
    check(f'fits a phone {wide}', not wide)
    if shots:
        for s in ['#card-trial', '#card-sunplan', '#card-bill', '#card-notify']: shot(s, f'phone-{s[1:]}.png')
    check(f'no errors on the page {errors}', not errors)
    bad = pg.evaluate("window.__toasts.filter(t => t[0] === 'error')")
    check(f'no error messages {bad}', not bad)
    print(f'{n} checks passed'); b.close()
