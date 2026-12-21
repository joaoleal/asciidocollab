import { AGENT_ACTIVITY_REANNOUNCE_MS, AGENT_ACTIVITY_WINDOW_MS, AgentActivityNews, AgentGrantId, FileNodeId, ProjectId } from '../../src';

const START = new Date('2026-12-10T10:00:00Z').getTime();
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440012');
const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440031');
const OTHER_GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440032');
const FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440101');
const OTHER_FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440102');

const after = (ms: number): Date => new Date(START + ms);

describe('AgentActivityNews', () => {
  it('counts an agent’s first request in a project as news, for each agent and each project', () => {
    const news = new AgentActivityNews();
    expect(news.isNews(GRANT, PROJECT, null, after(0))).toBe(true);
    expect(news.isNews(OTHER_GRANT, PROJECT, null, after(0))).toBe(true);
    expect(news.isNews(GRANT, OTHER_PROJECT, null, after(0))).toBe(true);
  });

  it('says nothing new of repeated reads until a minute after the last word', () => {
    const news = new AgentActivityNews();
    news.isNews(GRANT, PROJECT, FILE, after(0));
    const repeated = Array.from({ length: 100 }, (_, index) => news.isNews(GRANT, PROJECT, index % 2 === 0 ? FILE : null, after(index)));
    expect(repeated).not.toContain(true);
    expect(news.isNews(GRANT, PROJECT, FILE, after(AGENT_ACTIVITY_REANNOUNCE_MS - 1))).toBe(false);
    expect(news.isNews(GRANT, PROJECT, FILE, after(AGENT_ACTIVITY_REANNOUNCE_MS))).toBe(true);
    expect(news.isNews(GRANT, PROJECT, FILE, after(AGENT_ACTIVITY_REANNOUNCE_MS + 1))).toBe(false);
  });

  it('counts a file the agent was not using as news', () => {
    const news = new AgentActivityNews();
    news.isNews(GRANT, PROJECT, null, after(0));
    expect(news.isNews(GRANT, PROJECT, FILE, after(1))).toBe(true);
    expect(news.isNews(GRANT, PROJECT, OTHER_FILE, after(2))).toBe(true);
    expect(news.isNews(GRANT, PROJECT, FILE, after(3))).toBe(false);
  });

  it('counts an agent that comes back after it stopped counting as active as news', () => {
    const news = new AgentActivityNews();
    news.isNews(GRANT, PROJECT, FILE, after(0));
    expect(news.isNews(GRANT, PROJECT, FILE, after(AGENT_ACTIVITY_WINDOW_MS))).toBe(true);
  });
});
