/** The private key from the link. It is moved out of the address bar and kept for this tab only. */
const NAME = 'dave-world-key';
const given = /^#([\w-]{32})$/.exec(location.hash)?.[1];
if (given) {
  sessionStorage.setItem(NAME, given);
  history.replaceState(null, '', location.pathname);
}
const key = given ?? sessionStorage.getItem(NAME) ?? '';

/** Read one of World's JSON pages. */
export async function readData(name) {
  const response = await fetch(`/api/${name}`, {headers: {Authorization: `Bearer ${key}`}, cache: 'no-store'});
  if (!response.ok) throw Object.assign(new Error(await response.text()), {status: response.status});
  return response.json();
}
