export function sshProjectPrefix(host: string): string {
  return host + ' · ';
}

export function projectName(project: string): string {
  return project.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || project;
}
