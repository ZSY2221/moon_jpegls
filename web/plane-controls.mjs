const fieldNames = {
  id: 'planeId', name: 'planeName', format: 'planeFormat', scale: 'budgetScale',
  offset: 'budgetOffset', epsilon: 'budgetEpsilon', unit: 'budgetUnit',
};

const formats = { pgm: 'P5 PGM', 'raw-u16le': 'U16 RAW LE', 'raw-u16be': 'U16 RAW BE' };
const geometry = ['width', 'height', 'bits', 'maxval'];

function parseGroups(value) {
  if (!value.trim()) return undefined;
  return value.split('|').map((part) => {
    const match = /^(\d{1,3}(?:\s*,\s*\d{1,3})*)\s*\/\s*([012])$/.exec(part.trim());
    if (!match) throw new Error('Expected component IDs and ILV, e.g. 11,4/2 | 19/0');
    return { componentIds: match[1].split(',').map(Number), interleave: Number(match[2]) };
  });
}

export function mountPlaneControls({ get, translate, inspect, run, pick, invalidate }) {
  const rows = get('plane-rows');
  const panel = get('user-planes');
  const entries = [];
  let plans = [];
  let prepared;
  let abort;
  let timer;
  let draftError;
  let report;
  let locked = false;
  let stale = false;
  let nextKey = 0;
  const status = (key, detail = '') => {
    draftError = { key, detail };
    show();
  };

  const structureText = (plan) => plan.scans.map((scan) =>
    `[${scan.componentIds.join(', ')}] · ILV ${scan.interleave} · NEAR ${scan.near} · ${translate('planeLimiting', scan.limitingComponentIds.join(', '))}`).join(' / ');

  function show() {
    get('plane-status').dataset.state = stale ? 'stale' : report?.state ?? 'draft';
    get('plane-status').textContent = [
      stale ? translate('planeStale') : '',
      draftError ? translate(draftError.key, draftError.detail) : '',
    ].filter(Boolean).join(' ');
    get('plane-plan').disabled = locked || entries.length < 2;
    get('plane-compare').disabled = locked || !prepared;
    get('plane-controls').disabled = locked;
    get('plane-draft').hidden = !stale || !prepared;
    get('plane-draft-plans').replaceChildren(...(stale ? prepared?.plans ?? [] : []).map((plan) => {
      const item = document.createElement('li');
      item.textContent = `${translate(`planeStrategy-${plan.strategy}`)} · ${structureText(plan)}`;
      return item;
    }));
    const candidates = get('plane-plans');
    candidates.replaceChildren(...plans.map((plan) => {
      const entry = document.createElement('li');
      entry.dataset.planId = plan.id;
      const current = report?.rows?.find(({ id }) => id === plan.id);
      const state = current?.status ?? 'not_run';
      entry.dataset.status = state;
      entry.dataset.selected = String(!stale && report?.selected === plan.id);
      entry.dataset.recommended = String(report?.recommended === plan.id);
      const title = document.createElement('strong');
      title.textContent = translate(`planeStrategy-${plan.strategy}`);
      const structure = document.createElement('p');
      structure.className = 'microcopy';
      structure.textContent = structureText(plan);
      const detail = document.createElement('p');
      detail.textContent = translate(`planeState-${state}`);
      if (current?.bytes !== undefined) detail.textContent +=
        ` · JLS ${current.bytes.toLocaleString()} B · sidecar ${current.sidecarBytes.toLocaleString()} B · ${current.elapsedMs.toFixed(1)} ms`;
      if (current?.error) detail.textContent += ` · ${current.error}`;
      if (current?.components) {
        const limits = document.createElement('ul');
        for (const item of current.components) {
          const component = document.createElement('li');
          component.textContent = translate('planeMeasured', item);
          limits.append(component);
        }
        entry.append(title, structure, detail, limits);
      } else entry.append(title, structure, detail);
      if (report?.recommended === plan.id) {
        const tag = document.createElement('span');
        tag.className = 'inspector-badge';
        tag.textContent = translate('planeSmallest');
        title.after(' ', tag);
      }
      if (!stale && report?.state === 'complete' && current?.status === 'passed') {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button';
        button.disabled = locked || report?.selected === plan.id;
        button.textContent = translate(report?.selected === plan.id ? 'planeSelected' : 'planeChoose');
        button.addEventListener('click', () => pick(plan.id));
        entry.append(button);
      }
      return entry;
    }));
  }

  function renderRows() {
    rows.replaceChildren(...entries.map((entry, index) => {
      const item = document.createElement('fieldset');
      item.dataset.planeKey = entry.key;
      const legend = document.createElement('legend');
      legend.textContent = `${index + 1}. ${entry.file.name}`;
      const fields = document.createElement('div');
      fields.className = 'plane-fields';
      for (const [key, label] of Object.entries(fieldNames)) {
        const wrapper = document.createElement('label');
        const caption = document.createElement('span');
        caption.textContent = translate(label);
        const control = document.createElement(key === 'format' ? 'select' : 'input');
        control.dataset.field = key;
        if (key === 'format') {
          control.add(new Option(translate('planeDeclareFormat'), ''));
          for (const [value, text] of Object.entries(formats)) control.add(new Option(text, value));
        } else if (key === 'id') {
          control.type = 'number';
          control.min = '0';
          control.max = '255';
        } else {
          control.type = 'text';
          control.maxLength = key === 'name' ? 80 : key === 'unit' ? 40 : 48;
          if (['scale', 'offset', 'epsilon'].includes(key)) control.inputMode = 'decimal';
        }
        control.value = entry[key];
        control.addEventListener('input', () => {
          entry[key] = control.value;
          get('plane-raw').hidden = entries.every(({ format }) => format === 'pgm');
          changed();
        });
        wrapper.append(caption, control);
        fields.append(wrapper);
      }
      const budget = document.createElement('p');
      budget.className = 'microcopy';
      budget.dataset.planeBudget = entry.key;
      const buttons = document.createElement('div');
      buttons.className = 'plane-actions';
      for (const [text, step] of [['planeEarlier', -1], ['planeLater', 1], ['planeRemove', 0]]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button';
        button.disabled = step !== 0 && (index + step < 0 || index + step >= entries.length);
        button.textContent = translate(text);
        button.addEventListener('click', () => {
          entries.splice(index, 1);
          if (step) entries.splice(index + step, 0, entry);
          renderRows();
          const retained = rows.querySelector(`[data-plane-key="${entry.key}"] [data-field="id"]`);
          (retained ?? get('plane-files')).focus();
          changed();
        });
        buttons.append(button);
      }
      item.append(legend, fields, budget, buttons);
      return item;
    }));
    get('plane-raw').hidden = entries.every(({ format }) => format === 'pgm');
    renderBudgets();
  }

  function renderBudgets() {
    const byId = new Map(prepared?.plans[0]?.components.map((component) => [component.id, component]));
    for (const entry of entries) {
      const budget = rows.querySelector(`[data-plane-budget="${entry.key}"]`);
      const info = byId.get(Number(entry.id));
      budget.textContent = info ? translate('planeInputBudget', info.nearLimit, entry.unit,
        prepared.snapshot.width, prepared.snapshot.height, prepared.snapshot.maxval) : '';
    }
  }

  function changed() {
    abort?.abort();
    clearTimeout(timer);
    prepared = undefined;
    stale ||= Boolean(report);
    if (!stale) plans = [];
    draftError = undefined;
    invalidate();
    renderBudgets();
    show();
    if (entries.length >= 2) timer = setTimeout(() => void check(), 350);
  }

  async function check() {
    if (locked || entries.length < 2) return;
    abort?.abort();
    clearTimeout(timer);
    const controller = new AbortController();
    abort = controller;
    status('planeChecking');
    try {
      const input = entries.map(({ id, name, format, file, scale, offset, epsilon, unit }) => ({
        id: id === '' ? NaN : Number(id), name, format, file,
        physical: { scale, offset, epsilon, unit, source: 'user_declared' },
      }));
      const raw = Object.fromEntries(geometry.map((key) => [key, get(`plane-${key}`).value]));
      const options = input.every(({ format }) => format === 'pgm') ? {} : Object.fromEntries(
        Object.entries(raw).map(([key, value]) => [key, value === '' ? undefined : Number(value)]),
      );
      const result = await inspect(input, options, parseGroups(get('plane-manual').value), controller.signal);
      if (controller.signal.aborted) return;
      prepared = result;
      if (!stale) plans = result.plans;
      renderBudgets();
      status('planeReady', result.plans.length);
    } catch (error) {
      if (!controller.signal.aborted) status('planeInputError', error.message);
    }
  }

  get('plane-files').addEventListener('change', ({ target }) => {
    const files = Array.from(target.files ?? []);
    target.value = '';
    if (entries.length + files.length > 4) {
      status('planeLimit');
      return;
    }
    for (const file of files) {
      let id = 1;
      while (entries.some((entry) => Number(entry.id) === id)) id++;
      entries.push({
        key: ++nextKey, file, id: String(id), name: file.name.replace(/\.[^.]+$/, '').slice(0, 80) || `Plane ${id}`,
        format: /\.pgm$/i.test(file.name) ? 'pgm' : '',
        scale: '1', offset: '0', epsilon: '0', unit: 'count',
      });
    }
    renderRows();
    changed();
  });
  for (const id of ['manual', ...geometry]) get(`plane-${id}`).addEventListener('input', changed);
  get('plane-plan').addEventListener('click', () => void check());
  get('plane-compare').addEventListener('click', () => {
    if (!prepared || locked) return;
    plans = prepared.plans;
    report = undefined;
    stale = false;
    void run(prepared);
  });
  document.querySelector('[href="#user-planes"]')?.addEventListener('click', () => { panel.open = true; });
  return {
    changed,
    renderLocale() { renderRows(); show(); },
    setLocked(value) { if (locked !== value) { locked = value; show(); } },
    update(value) {
      report = value;
      if (value?.state) draftError = { key: `planeState-${value.state}`, detail: '' };
      show();
    },
  };
}
