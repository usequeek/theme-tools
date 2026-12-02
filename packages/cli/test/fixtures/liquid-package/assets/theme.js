import { open } from './js/open.js';
import { greet } from './js/greet.js';
document.addEventListener('click', (event) => { if (event.target.closest('[data-mini-open]')) open(greet('mini')); });
