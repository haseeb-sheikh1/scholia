function computePresetDate(preset: string, customValue: string): string | null {
  if (preset === 'custom') {
    return customValue || null;
  }
  const daysMap: Record<string, number> = {
    '1d': 1,
    '3d': 3,
    '7d': 7,
    '30d': 30,
  };
  const days = daysMap[preset] ?? 7;
  const d = new Date();
  d.setDate(d.getDate() + days);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function initEmailWidgets(): void {
  document.querySelectorAll<HTMLElement>('.reminder-widget').forEach((widget) => {
    if (widget.dataset.initialized === 'true') return;
    widget.dataset.initialized = 'true';

    const endpoint = (widget.dataset.endpoint || '').trim();
    const entryTitle = widget.dataset.entryTitle || document.title;
    const entryUrl = widget.dataset.entryUrl || window.location.href;

    const tabs = widget.querySelectorAll<HTMLButtonElement>('[data-tab]');
    const forms = widget.querySelectorAll<HTMLFormElement>('[data-form]');

    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        tabs.forEach((t) => {
          const active = t.dataset.tab === target;
          t.classList.toggle('is-active', active);
          t.setAttribute('aria-selected', String(active));
        });
        forms.forEach((f) => {
          f.hidden = f.dataset.form !== target;
        });
      });
    });

    const presetSelect = widget.querySelector<HTMLSelectElement>('select[name="preset"]');
    const customWrap = widget.querySelector<HTMLElement>('[data-custom-date-wrap]');
    const customInput = widget.querySelector<HTMLInputElement>('input[name="customDate"]');

    if (customInput) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      customInput.min = tomorrow.toISOString().split('T')[0];
    }

    if (presetSelect && customWrap) {
      presetSelect.addEventListener('change', () => {
        customWrap.hidden = presetSelect.value !== 'custom';
      });
    }

    function showStatus(
      formType: string,
      kind: 'success' | 'error' | 'info',
      message: string,
    ) {
      const box = widget.querySelector<HTMLElement>(`[data-status="${formType}"]`);
      if (!box) return;
      box.className = `reminder-status reminder-status--${kind}`;
      box.textContent = message;
      box.hidden = false;
    }

    forms.forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const formType = form.dataset.form || 'reminder';
        const data = new FormData(form);
        const email = String(data.get('email') || '').trim();
        const honeypot = String(data.get('website_url') || '').trim();

        if (honeypot) {
          showStatus(formType, 'success', 'Thank you. Your request has been received.');
          form.reset();
          return;
        }

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          showStatus(formType, 'error', 'Please enter a valid email address to continue.');
          return;
        }

        if (!endpoint) {
          showStatus(
            formType,
            'info',
            'Email service is temporarily unavailable. Please try again later.',
          );
          return;
        }

        const payload: Record<string, string> = {
          action: formType === 'subscribe' ? 'subscribe' : 'remind',
          email,
          website_url: honeypot,
        };

        if (formType === 'reminder') {
          const preset = String(data.get('preset') || '7d');
          const customDate = String(data.get('customDate') || '');
          const remindDate = computePresetDate(preset, customDate);
          if (!remindDate) {
            showStatus(formType, 'error', 'Please choose a future date for your reminder.');
            return;
          }
          payload.remindAt = remindDate;
          payload.note = String(data.get('note') || '').trim().slice(0, 280);
          payload.essayTitle = entryTitle;
          payload.essayUrl = entryUrl || window.location.href;
        }

        const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;
        showStatus(formType, 'info', 'Sending your request…');

        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            credentials: 'omit',
            headers: {
              'Content-Type': 'text/plain;charset=utf-8',
            },
            body: JSON.stringify(payload),
            redirect: 'follow',
          });

          const text = await res.text();
          let result: { ok?: boolean; message?: string; error?: string } = {};
          try {
            result = JSON.parse(text);
          } catch {
            result = {
              ok: false,
              error: 'We could not process your request just now. Please try again shortly.',
            };
          }

          if (res.ok && result.ok !== false) {
            showStatus(
              formType,
              'success',
              result.message ||
                'Please check your inbox for a confirmation email to complete your request.',
            );
            form.reset();
            if (customWrap) customWrap.hidden = true;
          } else {
            showStatus(
              formType,
              'error',
              result.error || 'We could not complete your request. Please try again shortly.',
            );
          }
        } catch {
          showStatus(
            formType,
            'error',
            'We could not reach the email service. Please check your connection and try again.',
          );
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    });
  });
}
