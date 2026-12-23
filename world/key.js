/** The private key from the link. It is moved out of the address bar and kept for this tab only. */
const NAME = 'dave-world-key';
const given = /^#([\w-]{32})$/.exec(location.hash)?.[1];
if (given) {
  sessionStorage.setItem(NAME, given);
  history.replaceState(null, '', location.pathname);
}
const key = given ?? sessionStorage.getItem(NAME) ?? '';

/** Ask World to do something to an agent. Always resolves to {ok, message}. */
export async function act(request) {
  try {
    const response = await fetch('/api/act', {
      method: 'POST', headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/json'}, body: JSON.stringify(request),
    });
    return response.ok ? await response.json() : {ok: false, message: await response.text()};
  } catch { return {ok: false, message: 'World did not answer. Check the terminal to see whether it arrived.'}; }
}

/** Read one of World's JSON pages. */
export async function readData(name) {
  const response = await fetch(`/api/${name}`, {headers: {Authorization: `Bearer ${key}`}, cache: 'no-store'});
  if (!response.ok) throw Object.assign(new Error(await response.text()), {status: response.status});
  return response.json();
}
