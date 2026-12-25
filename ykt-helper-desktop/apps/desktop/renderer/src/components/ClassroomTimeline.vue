<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import type {
  BrowserEnvironment,
  ClassroomTimelineEntry,
  PanelNavigation,
  Presentation,
  ProblemContext,
} from '@ykt/contracts';

const props = defineProps<{
  environment: BrowserEnvironment;
  lessonId: string;
  refresh: number;
  active: boolean;
  presentations: readonly Presentation[];
  problems: readonly ProblemContext[];
}>();
const emit = defineEmits<{
  navigate: [page: 'problems' | 'courseware', route: PanelNavigation];
}>();

const entries = shallowRef<readonly ClassroomTimelineEntry[]>([]);
const failed = ref(false);
const loading = ref(true);
const filters = [
  { id: 'all', label: '全部' },
  { id: 'problem', label: '题目' },
  { id: 'notification', label: '通知' },
] as const;
const filter = ref<(typeof filters)[number]['id']>('all');
const limit = ref(20);
const expanded = ref(new Set<number>());
const filtered = computed(() =>
  entries.value.filter(
    (item) => filter.value === 'all' || item.kind === filter.value,
  ),
);

watch(
  () => [props.active, props.refresh],
  async (_, __, onCleanup) => {
    if (!props.active) return;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    try {
      const next = await window.yuketang.listClassroomTimeline(
        props.environment,
        props.lessonId,
      );
      if (stale) return;
      entries.value = next;
      failed.value = false;
    } catch {
      if (!stale) failed.value = true;
    } finally {
      if (!stale) loading.value = false;
    }
  },
  { immediate: true },
);

const times = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const visible = computed(() =>
  filtered.value.slice(0, limit.value).map((item) => {
    // Use the collected question's binding first. Server events can have stale
    // presentation/slide IDs, and a report may combine several decks.
    const problem =
      item.problemId &&
      props.problems.find(
        (p) => p.lessonId === props.lessonId && p.id === item.problemId,
      );
    const presentationId = problem
      ? problem.presentationId
      : item.presentationId;
    const slideId = problem ? problem.slideId : item.slideId;
    const deck = props.presentations.find(
      (p) =>
        p.lessonId === props.lessonId &&
        (p.id === presentationId ||
          (p.id === 'report-' + props.lessonId &&
            slideId &&
            p.slides.some((s) => s.id === slideId))),
    );
    const page = item.page ?? (item.kind === 'courseware' ? 1 : undefined);
    const slide = slideId
      ? deck?.slides.find((s) => s.id === slideId)
      : page
        ? deck?.slides[page - 1]
        : undefined;
    const context = {
      origin: 'classroom' as const,
      environment: props.environment,
      lessonId: props.lessonId,
    };
    const question: PanelNavigation | undefined = problem
      ? { ...context, kind: 'problem', problemId: problem.id }
      : undefined;
    const courseware: PanelNavigation | undefined =
      deck && slide
        ? {
            ...context,
            kind: 'slide',
            presentationId: deck.id,
            slideId: slide.id,
          }
        : undefined;
    const long = item.detail.length > 160 || item.detail.split('\n').length > 4;
    return {
      item,
      question,
      courseware,
      long,
      caption: problem ? problem.prompt : deck?.title,
      page: slide && deck ? deck.slides.indexOf(slide) + 1 : null,
    };
  }),
);

function toggle(id: number) {
  if (expanded.value.has(id)) expanded.value.delete(id);
  else expanded.value.add(id);
}
</script>

<template>
  <section class="timeline" aria-label="课堂时间线">
    <header>
      <h3>
        课堂时间线 <span>{{ entries.length }}</span>
      </h3>
      <div role="group" aria-label="筛选事件">
        <button
          v-for="tab in filters"
          :key="tab.id"
          type="button"
          :aria-pressed="filter === tab.id"
          @click="
            filter = tab.id;
            limit = 20;
          "
        >
          {{ tab.label }}
        </button>
      </div>
    </header>
    <p v-if="failed" role="status">时间线同步失败，请刷新课堂。</p>
    <p v-else-if="loading">正在读取课堂事件…</p>
    <p v-else-if="!entries.length">
      暂无事件。连接课堂后，发题、课件放映和通知将显示在这里。
    </p>
    <p v-else-if="!filtered.length">暂无此类事件。</p>
    <ol>
      <li
        v-for="{ item, question, courseware, page, long, caption } in visible"
        :key="item.id"
        :data-kind="item.kind"
      >
        <time
          :title="
            item.occurredAt
              ? new Date(item.occurredAt).toLocaleString('zh-CN')
              : '时间未知'
          "
          >{{ item.occurredAt ? times.format(item.occurredAt) : '—' }}</time
        >
        <article>
          <strong>{{ item.title }}</strong>
          <div v-if="caption && caption !== item.detail" class="caption">
            {{ caption }}
          </div>
          <p
            v-if="item.detail && item.detail !== item.title"
            :class="{ preview: long && !expanded.has(item.id) }"
          >
            {{ item.detail }}
          </p>
          <button
            v-if="long"
            type="button"
            :aria-expanded="expanded.has(item.id)"
            @click="toggle(item.id)"
          >
            {{ expanded.has(item.id) ? '收起' : '展开全文' }}
          </button>
          <button
            v-if="question"
            type="button"
            @click="emit('navigate', 'problems', question)"
          >
            查看题目
          </button>
          <button
            v-if="courseware"
            type="button"
            @click="emit('navigate', 'courseware', courseware)"
          >
            课件第 {{ page }} 页
          </button>
        </article>
      </li>
    </ol>
    <button
      v-if="limit < filtered.length"
      type="button"
      class="earlier"
      @click="limit += 20"
    >
      查看更早记录
    </button>
  </section>
</template>

<style scoped>
.timeline {
  margin-top: 16px;
  border-top: 1px solid var(--line);
  font-size: 13px;
}
header,
header div {
  display: flex;
  align-items: center;
}
header {
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
  padding: 13px 0;
}
h3 {
  margin: 0;
  font-size: 14px;
}
h3 span {
  color: var(--text-muted);
  font-weight: 400;
  font-size: 12px;
}
header div {
  background: var(--surface-subtle);
  border-radius: 7px;
  padding: 3px;
}
button {
  color: var(--green-strong);
  border: 0;
  background: transparent;
  padding: 0;
  min-height: 26px;
  font-size: inherit;
}
button:hover {
  text-decoration: underline;
}
header button {
  padding: 0 9px;
  border-radius: 5px;
  color: var(--text-muted);
}
header button[aria-pressed='true'] {
  background: var(--surface);
  color: var(--green-strong);
  font-weight: 600;
  box-shadow: 0 1px 3px #0001;
}
ol {
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  --dot: var(--panel-edge-focused);
}
time {
  padding-top: 3px;
  color: var(--text-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
article {
  position: relative;
  border-left: 1px solid var(--line);
  padding: 0 0 16px 14px;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
article::before {
  content: '';
  position: absolute;
  left: -4px;
  top: 6px;
  width: 7px;
  height: 7px;
  background: var(--dot);
  border-radius: 50%;
  box-shadow: 0 0 0 3px var(--surface);
}
li:last-child article {
  border-color: transparent;
  padding-bottom: 0;
}
li[data-kind='problem'] {
  --dot: var(--green);
}
li[data-kind='notification'],
li[data-kind='random-pick'] {
  --dot: #b56b14;
}
li[data-kind='courseware'] {
  --dot: #4c75b8;
}
strong {
  display: block;
  font-weight: 600;
}
p {
  margin: 3px 0;
  white-space: pre-wrap;
  line-height: 1.6;
  color: var(--text-muted);
}
li[data-kind='notification'] p {
  color: var(--text);
}
.caption {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.preview {
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
article button {
  margin-right: 12px;
}
.earlier {
  width: 100%;
  margin-top: 12px;
}
</style>
