// Archon 0.19 lists all active node ids. Older rows may name only one step.
export function runStep({ active_nodes, current_step_name }) {
  if (Array.isArray(active_nodes) && active_nodes.length) return active_nodes.join(', ');
  return typeof current_step_name === 'string' && current_step_name ? current_step_name : null;
}
