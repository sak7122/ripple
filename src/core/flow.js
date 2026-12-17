/**
 * Arranges affected issues along the architecture: the technology a decision
 * dropped, the components that use it, and the components that call those.
 */
export function flowOf(impacts) {
  const techs = new Map();
  const unlinked = [];
  const named = (list, name, extra) => {
    let found = list.find((item) => item.name === name);
    if (!found) list.push((found = { name, impacts: [], ...extra }));
    return found;
  };

  for (const impact of impacts) {
    if (impact.status === 'dismissed' || impact.status === 'resolved') continue;
    if (!impact.code) {
      unlinked.push(impact);
      continue;
    }
    const { kind, tech, path } = impact.code;
    if (!techs.has(tech)) techs.set(tech, []);
    const owner = named(techs.get(tech), path.at(-2), { callers: [] });
    (kind === 'direct' ? owner : named(owner.callers, path[0])).impacts.push(impact);
  }

  return { tree: [...techs].map(([tech, components]) => ({ tech, components })), unlinked };
}
