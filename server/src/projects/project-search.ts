/**
 * Case-insensitive name/id filter for `GET /api/projects?search=`.
 * The filter runs in JavaScript over the accessible project list, so the query
 * never reaches SQL and an SQL-looking string simply matches nothing.
 */
export function filterProjectsBySearch<T extends { id: string; name: string }>(
  projects: T[],
  search: string | undefined,
): T[] {
  const query = (search ?? "").trim().toLowerCase();
  if (!query) return projects;
  return projects.filter(
    project => project.name.toLowerCase().includes(query) || project.id.toLowerCase().includes(query),
  );
}
