// Asks run-e2e.mjs to do one of its few things (DO), and waits until it is done.
const answer = http.post(`${CONTROL_URL}/${DO}`, { body: '' });
if (!answer.ok) throw new Error(`${DO}: ${answer.body}`);
console.log(`${DO}: ${answer.body}`);
