// Hash navigation leaves the document's directory unchanged on static hosts.
export const namespace = 'loopme:' + new URL('.', document.baseURI).pathname;
export const routeSearch = () => location.hash.split('?')[1] ?? '';
