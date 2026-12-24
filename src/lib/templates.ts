import type { LayoutMode, MapDoc, Sheet, Topic } from '../types'
import { uid } from './tree'

/** 模板节点构造：标题 + 子节点 + 额外字段（备注 / 任务 / 图标等） */
function t(title: string, children: Topic[] = [], extra: Partial<Topic> = {}): Topic {
  return { id: uid(), title, children, ...extra }
}

function docOf(title: string, structure: LayoutMode, root: Topic): MapDoc {
  const sheet: Sheet = { id: uid(), title: '画布 1', structure, root }
  return { sheets: [sheet], activeSheetId: sheet.id }
}

export interface TemplateDef {
  id: string
  name: string
  desc: string
  /** 卡片上的示意图标 */
  icon: string
  /** 卡片强调色 */
  accent: string
  structure: LayoutMode
  build(): MapDoc
}

export const TEMPLATES: TemplateDef[] = [
  {
    id: 'blank',
    name: '空白脑图',
    desc: '从中心主题开始自由发散',
    icon: '🗺️',
    accent: '#2f6fed',
    structure: 'logical-right',
    build: () => docOf('画布 1', 'logical-right', t('中心主题', [t('主题 1'), t('主题 2'), t('主题 3')])),
  },
  {
    id: 'weekly',
    name: '周报',
    desc: '本周进展 / 问题风险 / 下周计划',
    icon: '📅',
    accent: '#2563eb',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('本周工作（第 1 周）', [
          t('✅ 本周完成', [
            t('需求评审与拆解', [], { task: { done: true } }),
            t('接口联调', [], { task: { done: true } }),
          ]),
          t('🚧 进行中', [
            t('性能优化专项', [], { task: { progress: 60, assignee: '我', due: '2026-01-10' } }),
            t('埋点数据核对', [], { task: { progress: 30, due: '2026-01-09' } }),
          ]),
          t('⚠️ 问题与风险', [t('依赖第三方接口不稳定', [], { icon: '⚠️' }), t('测试环境数据缺失')]),
          t('📌 下周计划', [
            t('完成性能优化并出报告', [], { task: { assignee: '我', due: '2026-01-14' } }),
            t('补齐核心链路用例', [], { task: { due: '2026-01-15' } }),
          ]),
        ]),
      ),
  },
  {
    id: 'reading',
    name: '读书笔记',
    desc: '核心观点 / 金句 / 行动清单',
    icon: '📖',
    accent: '#15803d',
    structure: 'mindmap',
    build: () =>
      docOf(
        '画布 1',
        'mindmap',
        t('《书名》', [
          t('一句话总结', [t('用一句话概括这本书在讲什么')]),
          t('核心观点', [t('观点 1', [t('支撑论据 / 案例')]), t('观点 2'), t('观点 3')]),
          t('金句摘录', [t('摘录原文，标注页码')]),
          t('对我的启发', [t('能用在什么场景')]),
          t('行动清单', [
            t('读完当天写 300 字复盘', [], { task: { assignee: '我', due: '2026-01-12' } }),
            t('把方法用到当前项目', [], { task: { progress: 20 } }),
          ]),
        ]),
      ),
  },
  {
    id: 'project',
    name: '项目拆解',
    desc: '目标 / 里程碑 / 模块 / 风险',
    icon: '🧩',
    accent: '#7c3aed',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('项目名称', [
          t('目标与范围', [t('业务目标'), t('不在范围内的事项')]),
          t('里程碑', [
            t('M1 需求冻结', [], { task: { done: true, due: '2026-01-05' } }),
            t('M2 开发完成', [], { task: { progress: 40, due: '2026-01-22' } }),
            t('M3 提测验收', [], { task: { due: '2026-02-02' } }),
          ]),
          t('模块拆解', [t('前端'), t('后端'), t('数据与埋点'), t('测试')]),
          t('依赖与风险', [t('依赖团队', [t('待确认接口人')]), t('风险项', [t('排期冲突')])]),
          t('交付物', [t('产品文档 / 技术方案 / 测试报告')]),
        ]),
      ),
  },
  {
    id: 'okr',
    name: 'OKR 目标',
    desc: '目标 / 关键结果 / 行动项',
    icon: '🎯',
    accent: '#ea580c',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('Q1 OKR', [
          t('O1：提升产品体验', [
            t('KR1：核心路径耗时 -30%', [], { task: { progress: 50 } }),
            t('KR2：NPS 提升到 45', [], { task: { progress: 20 } }),
            t('行动项', [t('性能专项', [], { task: { assignee: '我' } }), t('用户访谈 5 场')]),
          ]),
          t('O2：规模化交付', [
            t('KR1：交付周期缩短到 2 周', [], { task: { progress: 35 } }),
            t('KR2：自动化用例覆盖 60%', [], { task: { progress: 15 } }),
          ]),
        ]),
      ),
  },
  {
    id: 'meeting',
    name: '会议纪要',
    desc: '结论 / 待办 / 责任人与时间',
    icon: '🗒️',
    accent: '#0d9488',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('会议主题（2026-01-08）', [
          t('参会人', [t('主持人')]),
          t('议题', [t('议题 1'), t('议题 2')]),
          t('结论', [t('结论 1', [], { note: '补充背景与依据' }), t('结论 2')]),
          t('待办事项', [
            t('明确排期并同步邮件', [], { task: { assignee: '张三', due: '2026-01-09' } }),
            t('输出接口文档', [], { task: { assignee: '李四', due: '2026-01-10' } }),
          ]),
          t('下次会议', [t('时间 / 议题')]),
        ]),
      ),
  },
]

export function findTemplate(id: string): TemplateDef | undefined {
  return TEMPLATES.find((x) => x.id === id)
}

export function buildDocFromTemplate(id: string): MapDoc {
  const tpl = findTemplate(id) || TEMPLATES[0]
  return tpl.build()
}
