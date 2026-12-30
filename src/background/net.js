// JSON fetch with a timeout and a couple of retries for transient failures.
(function (root) {
  const RH = (root.RH = root.RH || {});
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  RH.fetchJson = async function (url, { label = 'Data', timeout = 15000, retries = 2 } = {}) {
    for (let attempt = 0; ; attempt++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeout);
      let failure;
      try {
        const res = await fetch(url, { signal: ctl.signal });
        if (res.ok) return await res.json();
        failure = new Error(`${label} request failed (${res.status})`);
        failure.status = res.status;
        if (res.status !== 429 && res.status < 500) throw Object.assign(failure, { permanent: true });
      } catch (e) {
        if (e.permanent) throw e;
        failure = failure || new Error(e.name === 'AbortError' ? `${label} request timed out` : `${label} server can't be reached`);
      } finally {
        clearTimeout(timer);
      }
      if (attempt >= retries) throw failure;
      await sleep(400 * 3 ** attempt);
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
