import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

async function loadBudgetModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-core-'));
    try {
        for (const file of ['budgetYear.ts', 'budgetTree.ts', 'reconcile.ts']) {
            const raw = fs.readFileSync(path.join(REPO_ROOT, 'components/budget', file), 'utf8');
            const rewritten = raw.replace(/from '\.\/budgetYear'/g, "from './budgetYear.mjs'");
            const { outputText } = ts.transpileModule(rewritten, {
                compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
            });
            fs.writeFileSync(path.join(tmpDir, file.replace(/\.ts$/, '.mjs')), outputText);
        }
        const budgetYear = await import(pathToFileURL(path.join(tmpDir, 'budgetYear.mjs')).href);
        const budgetTree = await import(pathToFileURL(path.join(tmpDir, 'budgetTree.mjs')).href);
        const reconcile = await import(pathToFileURL(path.join(tmpDir, 'reconcile.mjs')).href);
        return { budgetYear, budgetTree, reconcile };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const { budgetYear, budgetTree, reconcile } = await loadBudgetModules();

describe('budgetTree behavioral operations', () => {
    const makeSampleTree = () => [
        {
            id: 'dept-1',
            name: '증진팀',
            type: 'root',
            amount: 300000,
            children: [
                {
                    id: 'grp-1',
                    name: '사업비',
                    type: 'hang',
                    amount: 300000,
                    children: [
                        { id: 'item-a', name: '홍보물제작', type: 'mok', amount: 100000, children: [] },
                        {
                            id: 'item-b',
                            name: '교육강사료',
                            type: 'mok',
                            amount: 200000,
                            children: [
                                { id: 'sub-b1', name: '상반기강사료', type: 'semok', amount: 200000, children: [] },
                            ],
                        },
                    ],
                },
            ],
        },
        {
            id: 'dept-2',
            name: '회복팀',
            type: 'root',
            amount: 50000,
            children: [
                { id: 'item-c', name: '자조모임다과', type: 'mok', amount: 50000, children: [] },
            ],
        },
    ];

    it('moves nodes across siblings, groups, loose containers, and parent-child levels without mutating input tree', () => {
        const original = makeSampleTree();
        const frozenJson = JSON.stringify(original);

        const moveInsideParent = budgetTree.moveNode(original, 'item-c', 'item-a', 'inside');
        assert.equal(moveInsideParent.ok, true);
        assert.equal(JSON.stringify(original), frozenJson);
        const itemAAfter = moveInsideParent.tree[0].children[0].children[0];
        assert.equal(itemAAfter.children.length, 1);
        assert.equal(itemAAfter.children[0].id, 'item-c');
        assert.equal(itemAAfter.children[0].type, 'semok');

        const moveToLoose = budgetTree.moveNode(moveInsideParent.tree, 'item-c', 'loose-dept-2', 'inside');
        assert.equal(moveToLoose.ok, true);
        assert.equal(moveToLoose.tree[1].children[0].id, 'item-c');
        assert.equal(moveToLoose.tree[1].children[0].type, 'mok');

        const reorder = budgetTree.moveNode(original, 'item-b', 'item-a', 'before');
        assert.equal(reorder.ok, true);
        assert.deepEqual(
            reorder.tree[0].children[0].children.map((n) => n.id),
            ['item-b', 'item-a']
        );
    });

    it('rejects illegal moves: moving root/hang, moving into self/descendant, or nesting a parent that has children', () => {
        const tree = makeSampleTree();

        assert.equal(budgetTree.moveNode(tree, 'dept-1', 'dept-2', 'after').ok, false);
        assert.equal(budgetTree.moveNode(tree, 'grp-1', 'dept-2', 'inside').ok, false);
        assert.equal(budgetTree.moveNode(tree, 'item-b', 'item-b', 'inside').ok, false);
        assert.equal(budgetTree.moveNode(tree, 'item-b', 'sub-b1', 'after').ok, false);

        const parentWithChildIntoAnother = budgetTree.moveNode(tree, 'item-b', 'item-a', 'inside');
        assert.equal(parentWithChildIntoAnother.ok, false);
        assert.match(parentWithChildIntoAnother.message, /새끼 항목/);
    });

    it('computes rollupAmount, balanceAndRatio, resolveOwnAmount, withZeroAmounts, findDepartmentOfNode, and collectSubtreeItemNames', () => {
        assert.equal(budgetTree.rollupAmount(100, []), 100);
        assert.equal(budgetTree.rollupAmount(100, [0, 0]), 0);
        assert.equal(budgetTree.rollupAmount(100, [40, 80]), 120);

        assert.deepEqual(budgetTree.balanceAndRatio(200, 50), { balance: 150, ratio: 25 });
        assert.deepEqual(budgetTree.balanceAndRatio(0, 50), { balance: -50, ratio: 0 });

        assert.equal(budgetTree.resolveOwnAmount({ budgetAmount: 70000 }, 50000, true), 70000);
        assert.equal(budgetTree.resolveOwnAmount({}, 50000, true), 50000);
        assert.equal(budgetTree.resolveOwnAmount({}, 50000, false), 0);

        const tree = makeSampleTree();
        const zeroed = budgetTree.withZeroAmounts(tree);
        assert.equal(zeroed[0].amount, 0);
        assert.equal(zeroed[0].children[0].children[0].amount, 0);

        assert.equal(budgetTree.findDepartmentOfNode(tree, 'sub-b1')?.id, 'dept-1');
        assert.equal(budgetTree.findDepartmentOfNode(tree, 'missing'), null);
        assert.deepEqual(budgetTree.collectSubtreeItemNames(tree[0]), ['홍보물제작', '교육강사료', '상반기강사료']);
    });

    it('syncHierarchyTreeWithPlans adds new departments/items, prunes orphan leaves while keeping hang groups, and migratePlansOnRename rekeys plans', () => {
        const opts = {
            normalizeDept: budgetYear.normalizeDepartmentName,
            normalizeItem: budgetYear.normalizeBudgetItem,
            toBaseKey: (dept, item) => `${budgetYear.normalizeDepartmentName(dept)}__${budgetYear.normalizeBudgetItem(item)}`,
            stripYear: (key) => key.replace(/^\d{4}::/, ''),
            getPlanYear: (plan) => plan.year || 2025,
            legacyYear: 2025,
        };

        const synced = budgetTree.syncHierarchyTreeWithPlans(
            makeSampleTree(),
            {
                [`2025::${opts.toBaseKey('증진팀', '홍보물제작')}`]: { department: '증진팀', budgetItem: '홍보물제작', budgetAmount: 150000, year: 2025 },
                [`2026::${opts.toBaseKey('남부분소', '방문키트')}`]: { department: '남부분소', budgetItem: '방문키트', budgetAmount: 90000, year: 2026 },
            },
            opts
        );

        assert.equal(synced.changed, true);
        const jjGroup = synced.tree.find((r) => r.name === '증진팀').children[0];
        assert.equal(jjGroup.type, 'hang');
        assert.deepEqual(jjGroup.children.map((c) => c.name), ['홍보물제작']);
        assert.equal(jjGroup.amount, 150000);

        const southRoot = synced.tree.find((r) => r.name === '남부분소');
        assert.ok(southRoot);
        assert.equal(southRoot.children[0].name, '방문키트');
        assert.equal(southRoot.children[0].amount, 0);

        const migrated = budgetTree.migratePlansOnRename(
            {
                '2026::증진팀__홍보물제작': {
                    department: '증진팀',
                    budgetItem: '홍보물제작',
                    category2: '홍보물제작',
                    year: 2026,
                },
            },
            {
                oldDepartment: '증진팀',
                newDepartment: '마음증진팀',
                oldItemName: '홍보물제작',
                newItemName: '캠페인물품',
            },
            {
                normalizeDept: budgetYear.normalizeDepartmentName,
                normalizeItem: budgetYear.normalizeBudgetItem,
                toPlanKey: (year, dept, item) => `${year}::${dept}__${item}`,
                getPlanYear: (plan) => plan.year || 2026,
            }
        );

        assert.equal(migrated.changed, true);
        assert.deepEqual(migrated.deletedKeys, ['2026::증진팀__홍보물제작']);
        assert.deepEqual(migrated.updatedKeys, ['2026::마음증진팀__캠페인물품']);
        assert.equal(migrated.plans['2026::마음증진팀__캠페인물품'].category2, '캠페인물품');
    });
});

describe('reconcileBudget linking, split payments, explicit unlink, and ranked suggestions', () => {
    it('links stored approvalNo, description [TAG], and single auto-match, respects approvalNo="" unlink, and ranks suggestions', () => {
        const transactions = [
            {
                id: 'tx-1',
                type: '지출품의',
                approvalNo: 'AP-100',
                department: '증진팀',
                budgetItem: '홍보물제작',
                date: '2026-05-10',
                amount: 100000,
                year: 2026,
            },
            {
                id: 'tx-2',
                type: '지출품의',
                approvalNo: 'AP-200',
                department: '증진팀',
                budgetItem: '홍보물제작',
                date: '2026-05-15',
                amount: 50000,
                year: 2026,
            },
            {
                id: 'tx-3',
                type: '지출품의',
                approvalNo: 'AP-300',
                department: '증진팀',
                budgetItem: '홍보물제작',
                date: '2026-05-20',
                amount: 80000,
                year: 2026,
            },
            {
                id: 'tx-manual-ignored',
                type: '수기입력',
                approvalNo: 'AP-999',
                department: '증진팀',
                budgetItem: '홍보물제작',
                date: '2026-05-01',
                amount: 10000,
                year: 2026,
            },
        ];

        const plans = [
            {
                department: '증진팀',
                budgetItem: '홍보물제작',
                year: 2026,
                manualEntries: [
                    { id: 'e-placeholder', date: '2026-05-01', amount: 0, description: '', isPlaceholder: true },
                    { id: 'e-linked-1', date: '2026-05-10', amount: 60000, approvalNo: 'AP-100', description: '1차 분할결제' },
                    { id: 'e-tagged-2', date: '2026-05-11', amount: 40000, description: '[AP-100] 2차 분할결제' },
                    { id: 'e-auto-1', date: '2026-05-15', amount: 50000, description: '자동매칭 대상' },
                    { id: 'e-auto-dup', date: '2026-05-15', amount: 50000, description: '동일조건 두번째 행은 미연결' },
                    { id: 'e-unlinked-explicit', date: '2026-05-20', amount: 80000, approvalNo: '', description: '[AP-300] 수동 연결해제됨' },
                ],
            },
        ];

        assert.equal(reconcile.linkedApprovalNo({ id: '1', date: '2026-05-01', amount: 10, approvalNo: '', description: '[AP-1]' }), null);
        assert.equal(reconcile.linkedApprovalNo({ id: '2', date: '2026-05-01', amount: 10, approvalNo: ' AP-2 ' }), 'AP-2');
        assert.equal(reconcile.linkedApprovalNo({ id: '3', date: '2026-05-01', amount: 10, description: '비고 [AP-3]' }), 'AP-3');
        assert.equal(reconcile.linkedApprovalNo({ id: '4', date: '2026-05-01', amount: 10, description: '일반비고' }), undefined);

        const res = reconcile.reconcileBudget(2026, transactions, plans);
        assert.equal(res.proposals.length, 3);

        const p100 = res.proposals.find((p) => p.proposal.approvalNo === 'AP-100');
        assert.equal(p100.status, 'matched');
        assert.equal(p100.spent, 100000);
        assert.equal(p100.difference, 0);
        assert.deepEqual(
            p100.spendings.map((s) => s.linkSource),
            ['linked', 'tagged']
        );

        const p200 = res.proposals.find((p) => p.proposal.approvalNo === 'AP-200');
        assert.equal(p200.status, 'matched');
        assert.equal(p200.spendings.length, 1);
        assert.equal(p200.spendings[0].entry.id, 'e-auto-1');
        assert.equal(p200.spendings[0].linkSource, 'auto');

        const p300 = res.proposals.find((p) => p.proposal.approvalNo === 'AP-300');
        assert.equal(p300.status, 'proposal-only');
        assert.equal(p300.spent, 0);

        assert.deepEqual(
            res.unlinkedSpendings.map((u) => u.entry.id),
            ['e-auto-dup', 'e-unlinked-explicit']
        );
        const explicitUnlinked = res.unlinkedSpendings.find((u) => u.entry.id === 'e-unlinked-explicit');
        assert.equal(explicitUnlinked.suggestions[0].approvalNo, 'AP-300');
    });
});
