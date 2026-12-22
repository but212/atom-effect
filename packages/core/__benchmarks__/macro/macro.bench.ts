/**
 * @fileoverview Macro-benchmarks for atom-effect core
 * @description Combined real-world scenarios: Todo app, Data grid, Dependency graph, etc.
 */

import { describe, test } from 'vitest';
import { atom, atomLens, batch, computed, effect } from '../../dist';
import {
  benchEffectOptions,
  keep,
  macroBenchOptions,
  memoryBenchOptions,
  REPEATS,
} from '../utils/setup.js';

interface TodoItem {
  id: number;
  text: string;
  completed: boolean;
}

interface DataGridRow {
  id: number;
  name: string;
  department: string;
}

const SIZES = { small: 10, medium: 100, large: 1000 } as const;
type SizeKey = keyof typeof SIZES;

const generateGridData = (rows: number): DataGridRow[] => {
  const departments = ['Engineering', 'Sales', 'Marketing', 'HR', 'Finance'];
  const names = ['Alice', 'Bob', 'Charlie', 'David', 'Eve', 'Frank', 'Grace', 'Henry'];
  return Array.from({ length: rows }, (_, i) => ({
    id: i + 1,
    name: `${names[i % names.length]} ${Math.floor(i / names.length)}`,
    department: departments[i % departments.length] ?? 'Engineering',
  }));
};

const generateTodosBySizeKey = (size: SizeKey): TodoItem[] =>
  Array.from({ length: SIZES[size] }, (_, i) => ({
    id: i + 1,
    text: `Todo item ${i + 1}`,
    completed: i % 3 === 0,
  }));

const generateSearchCorpus = (size: SizeKey): string[] => {
  const words = ['apple', 'banana', 'cherry', 'date', 'elderberry', 'fig', 'grape', 'honeydew'];
  return Array.from({ length: SIZES[size] }, (_, i) => `${words[i % words.length]} item ${i}`);
};

// --- Domain Helpers ---
const filterTodos = (todos: TodoItem[], filter: 'all' | 'active' | 'completed') =>
  filter === 'all' ? todos : todos.filter((todo) => todo.completed === (filter === 'completed'));

const sortGridData = (rows: DataGridRow[], direction: 'asc' | 'desc') =>
  [...rows].sort((firstRow, secondRow) => {
    const comp = firstRow.name.localeCompare(secondRow.name);
    return direction === 'asc' ? comp : -comp;
  });

const initialLargeState = {
  users: Array.from({ length: 1000 }, (_, id) => ({ id, name: `U ${id}` })),
  posts: Array.from({ length: 5000 }, (_, id) => ({
    id,
    userId: id % 1000,
    content: `P ${id}`,
  })),
  comments: Array.from({ length: 4000 }, (_, id) => ({
    id,
    postId: id % 5000,
    text: `C ${id}`,
  })),
};

describe('Todo App: Comprehensive Workflow', () => {
  test('workflow comparison', async ({ bench }) => {
    let displayCount = 0;
    let rate = 0;
    const todosWorkflow = atom<TodoItem[]>([]);
    const filterWorkflow = atom<'all' | 'active' | 'completed'>('all');
    const filteredWorkflow = computed(() => filterTodos(todosWorkflow.value, filterWorkflow.value));

    // Principle 1: Well-designed unified data structure for statistics
    const todoStats = computed(() => {
      const todos = todosWorkflow.value;
      const total = todos.length;
      const completed = todos.filter((todo: TodoItem) => todo.completed).length;
      return {
        filteredLength: filteredWorkflow.value.length,
        rate: total === 0 ? 0 : (completed / total) * 100,
      };
    });

    const stopEffect = effect(() => {
      displayCount = todoStats.value.filteredLength;
      rate = todoStats.value.rate;
    }, benchEffectOptions);

    try {
      await bench.compare(
        bench('[Vanilla] full workflow: add → toggle → filter → delete → stats', () => {
          let vanillaTodos = Array.from({ length: 100 }, (_, index) => ({
            id: index,
            text: 'New',
            completed: false,
          }));
          let vanillaFilter: 'all' | 'active' | 'completed' = 'all';

          vanillaTodos = vanillaTodos.map((todo, index) =>
            index < 50 ? { ...todo, completed: true } : todo
          );
          vanillaFilter = 'active';
          vanillaTodos = vanillaTodos.slice(20);
          vanillaFilter = 'all';

          const filtered = filterTodos(vanillaTodos, vanillaFilter);
          const total = vanillaTodos.length;
          const completed = vanillaTodos.filter((todo) => todo.completed).length;
          const calculatedRate = total === 0 ? 0 : (completed / total) * 100;

          keep([filtered.length, calculatedRate]);
        }),
        bench('[Atom] full workflow: add → toggle → filter → delete → stats', () => {
          todosWorkflow.value = Array.from({ length: 100 }, (_, index) => ({
            id: index,
            text: 'New',
            completed: false,
          }));
          todosWorkflow.value = todosWorkflow.value.map((todo: TodoItem, index: number) =>
            index < 50 ? { ...todo, completed: true } : todo
          );
          filterWorkflow.value = 'active';
          todosWorkflow.value = todosWorkflow.value.slice(20);
          filterWorkflow.value = 'all';
          keep([displayCount, rate]);
        }),
        macroBenchOptions
      );
    } finally {
      stopEffect.dispose();
    }
  });
});

describe('Todo App: Input Size Tiers', () => {
  for (const size of ['small', 'medium', 'large'] as const) {
    test(`toggle filter ${size}`, async ({ bench }) => {
      const data = generateTodosBySizeKey(size);
      const todosAtom = atom<TodoItem[]>(data);
      const filterAtom = atom<'all' | 'active' | 'completed'>('all');
      const filtered = computed(() => filterTodos(todosAtom.value, filterAtom.value));
      let count = 0;
      const stopEffect = effect(() => {
        count = filtered.value.length;
      }, benchEffectOptions);

      let vanillaFilter: 'all' | 'active' | 'completed' = 'all';

      try {
        await bench.compare(
          bench(`[Atom] toggle filter (${size}: ${data.length} items)`, () => {
            filterAtom.value = filterAtom.value === 'all' ? 'active' : 'all';
            keep(count);
          }),
          bench(`[Vanilla] toggle filter (${size}: ${data.length} items)`, () => {
            vanillaFilter = vanillaFilter === 'all' ? 'active' : 'all';
            const filteredResult = filterTodos(data, vanillaFilter);
            keep(filteredResult.length);
          }),
          macroBenchOptions
        );
      } finally {
        stopEffect.dispose();
      }
    });
  }
});

describe('Data Grid: Core Operations (1000 Rows)', () => {
  const data = generateGridData(1000);
  const rows = atom(data); // Principle 1 & 3: Unified state to avoid redundant atom creations

  test('toggle sort comparison', async ({ bench }) => {
    let sortDir: 'asc' | 'desc' = 'asc';
    const sortDirAtom = atom<'asc' | 'desc'>('asc');
    const sortedRows = computed(() => sortGridData(rows.value, sortDirAtom.value));

    await bench.compare(
      bench('[Vanilla] toggle sort', () => {
        sortDir = sortDir === 'asc' ? 'desc' : 'asc';
        keep(sortGridData(data, sortDir)[0]);
      }),
      bench('[Atom] toggle sort', () => {
        sortDirAtom.value = sortDirAtom.value === 'asc' ? 'desc' : 'asc';
        keep(sortedRows.value[0]); // Principle 2: Details - consistent with vanilla [0] return value
      }),
      macroBenchOptions
    );
  });

  test('switch filter comparison', async ({ bench }) => {
    let selectedDepartment = 'Engineering';
    const departmentFilter = atom<string>('Engineering');
    const filteredRows = computed(() =>
      rows.value.filter((row: DataGridRow) => row.department === departmentFilter.value)
    );

    await bench.compare(
      bench('[Vanilla] switch filter', () => {
        selectedDepartment = selectedDepartment === 'Engineering' ? 'Sales' : 'Engineering';
        keep(data.filter((row) => row.department === selectedDepartment)[0]);
      }),
      bench('[Atom] switch filter', () => {
        departmentFilter.value = departmentFilter.value === 'Engineering' ? 'Sales' : 'Engineering';
        keep(filteredRows.value[0]); // Principle 2: Details - consistent [0] return value
      }),
      macroBenchOptions
    );
  });

  test('sort + filter + paginate comparison', async ({ bench }) => {
    let sortDirP: 'asc' | 'desc' = 'asc';
    const sortDirComplex = atom<'asc' | 'desc'>('asc');
    const paginatedRowsComplex = computed(() =>
      sortGridData(rows.value, sortDirComplex.value)
        .filter((row) => row.department === 'Engineering')
        .slice(0, 20)
    );

    await bench.compare(
      bench('[Vanilla] sort + filter + paginate', () => {
        sortDirP = sortDirP === 'asc' ? 'desc' : 'asc';
        const paginated = sortGridData(data, sortDirP)
          .filter((row) => row.department === 'Engineering')
          .slice(0, 20);
        keep(paginated[0]);
      }),
      bench('[Atom] sort + filter + paginate', () => {
        sortDirComplex.value = sortDirComplex.value === 'asc' ? 'desc' : 'asc';
        keep(paginatedRowsComplex.value[0]); // Principle 2: Details - consistent [0] return value
      }),
      macroBenchOptions
    );
  });
});

describe('Data Grid: Targeted Updates', () => {
  const ROW_COUNT = 1000;
  const data = generateGridData(ROW_COUNT);
  const rowsAtom = atom<DataGridRow[]>(data);
  const targetIdx = Math.floor(ROW_COUNT / 2);
  const nameLens = atomLens(rowsAtom, `${targetIdx}.name`);

  test('single cell update comparison', async ({ bench }) => {
    await bench.compare(
      bench(`[Manual] update single cell (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          const nextRows = [...rowsAtom.peek()];
          const targetRow = nextRows[targetIdx];
          if (targetRow) {
            nextRows[targetIdx] = { ...targetRow, name: `Updated ${i}` };
          }
          rowsAtom.value = nextRows;
        }
      }),
      bench(`[Lens] update single cell (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          nameLens.value = `Updated ${i}`;
        }
      }),
      macroBenchOptions
    );
  });
});

describe('Complex Graph Architecture', () => {
  const pyramidBase = Array.from({ length: 50 }, (_, index) => atom(index));
  let currentLevel = pyramidBase.map((someAtom) => computed(() => someAtom.value));
  while (currentLevel.length > 1) {
    const nextLevel: typeof currentLevel = [];
    for (let i = 0; i < currentLevel.length - 1; i++) {
      const left = currentLevel[i];
      const right = currentLevel[i + 1];
      if (left && right) {
        nextLevel.push(computed(() => left.value + right.value));
      }
    }
    currentLevel = nextLevel;
  }
  const pyramidApex = currentLevel[0];

  const mixedAtoms = Array.from({ length: 100 }, (_, i) => atom(i));
  const mixedComputeds = Array.from({ length: 200 }, (_, i) => {
    const left = mixedAtoms[i % mixedAtoms.length];
    const right = mixedAtoms[(i + 1) % mixedAtoms.length];
    return computed(() => (left?.value ?? 0) + (right?.value ?? 0));
  });

  const [circularAtomA, circularAtomB, circularAtomC] = [atom(1), atom(2), atom(3)];
  const circularComputedAB = computed(() => circularAtomA.value + circularAtomB.value);
  const circularComputedBC = computed(() => circularAtomB.value + circularAtomC.value);
  const circularComputedCA = computed(() => circularAtomC.value + circularAtomA.value);
  const circularComputedAll = computed(
    () => circularComputedAB.value + circularComputedBC.value + circularComputedCA.value
  );

  test('complex graph patterns comparison', async ({ bench }) => {
    await bench.compare(
      bench('pyramid pattern (50 levels)', () => {
        const first = pyramidBase[0];
        if (first) first.value += 1;
        if (pyramidApex) keep(pyramidApex.value);
      }),
      bench('mixed dependencies (100 atoms → 200 computeds)', () => {
        const first = mixedAtoms[0];
        if (first) first.value += 1;
        let last: any;
        for (const computedInstance of mixedComputeds) {
          last = computedInstance.value;
        }
        keep(last);
      }),
      bench(`circular avoidance (x${REPEATS})`, () => {
        let result: any;
        for (let i = 0; i < REPEATS; i++) {
          circularAtomA.value += 1;
          result = circularComputedAll.value;
        }
        keep(result);
      }),
      macroBenchOptions
    );
  });
});

describe('Large Grid with Lenses (50x50)', () => {
  type Cell = { value: number; color: string };
  const ROWS = 50;
  const COLS = 50;

  const initialGrid: Cell[][] = Array.from({ length: ROWS }, () =>
    Array.from({ length: COLS }, () => ({ value: 0, color: 'white' }))
  );
  const gridAtom = atom(initialGrid);
  const cellLenses = initialGrid.map((row, r) =>
    row.map((_, c) => atomLens(gridAtom, `${r}.${c}`))
  );

  const randomUpdates = Array.from({ length: 10 }, (_, i) => ({
    r: (i * 7) % ROWS,
    c: (i * 13) % COLS,
    value: i + 1,
  }));

  test('grid lens operations comparison', async ({ bench }) => {
    await bench.compare(
      bench('batch update: 10 random cells', () => {
        batch(() => {
          for (const update of randomUpdates) {
            const cell = cellLenses[update.r]?.[update.c];
            if (cell) {
              cell.value = { value: update.value, color: 'blue' };
            }
          }
        });
      }),
      bench('bulk update: replace full grid', () => {
        gridAtom.value = gridAtom
          .peek()
          .map((row: Cell[]) => row.map((cell: Cell) => ({ value: cell.value + 1, color: 'red' })));
      }),
      bench('read performance: 2500 lenses', () => {
        for (let r = 0; r < ROWS; r++) {
          const row = cellLenses[r];
          if (row) {
            for (let c = 0; c < COLS; c++) {
              keep(row[c]?.value);
            }
          }
        }
      }),
      macroBenchOptions
    );
  });
});

describe('Recursive Lens Depth Stress', () => {
  const DEPTH = 100;
  type StressTarget = { child: any };

  const source = atom({ child: null } as StressTarget);
  let currentLens = atomLens(source, 'child');

  for (let i = 1; i < DEPTH; i++) {
    currentLens = atomLens(currentLens, 'child');
  }

  const root: StressTarget = { child: null };
  let current = root;
  for (let i = 0; i < DEPTH; i++) {
    current = current.child = { child: null };
  }
  source.value = root;

  test('lens depth comparison', async ({ bench }) => {
    await bench.compare(
      bench(`read depth ${DEPTH} lens chain (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) keep(currentLens.value);
      }),
      bench(`update depth ${DEPTH} lens chain`, () => {
        currentLens.value = { child: 'done' };
      }),
      macroBenchOptions
    );
  });
});

describe('Memory & GC pressure', () => {
  test('memory and GC comparison', async ({ bench }) => {
    await bench.compare(
      bench('create and dispose 1000 units (atom/comp/effect)', () => {
        const someAtom = atom(0);
        const units: { dispose(): void }[] = [];
        for (let i = 0; i < 1000; i++) {
          if (i < 333) {
            units.push(atom(0));
          } else if (i < 666) {
            units.push(computed(() => someAtom.value + i));
          } else {
            units.push(effect(() => keep(someAtom.value), benchEffectOptions));
          }
        }
        for (const unit of units) {
          unit.dispose();
        }
        someAtom.dispose();
      }),
      bench('circular reference cleanup (100 cycles)', () => {
        for (let i = 0; i < 100; i++) {
          const firstAtom = atom<any>({ ref: null });
          const secondAtom = atom<any>({ ref: firstAtom });
          firstAtom.value = { ref: secondAtom };
          firstAtom.dispose();
          secondAtom.dispose();
        }
      }),
      memoryBenchOptions
    );
  });
});

describe('Large State Analysis', () => {
  test('large state comparison', async ({ bench }) => {
    await bench('10K entity state tree management', () => {
      const state = atom(initialLargeState);

      const counts = computed(() => ({
        usersCount: state.value.users.length,
        postsCount: state.value.posts.length,
        commentsCount: state.value.comments.length,
      }));

      keep(counts.value);
      state.value = { ...state.value, users: [...state.value.users, { id: 1000, name: 'New' }] };
      keep(counts.value);
      state.dispose();
    }).run(memoryBenchOptions);
  });
});

describe('Efficiency: Batching vs Manual Propagation', () => {
  test('form reset comparison', async ({ bench }) => {
    // Scenario 1: Form Reset (20 fields)
    const formFields = Array.from({ length: 20 }, () => atom('initial'));
    const isFormValid = computed(() => formFields.every((f) => f.value.length > 0));
    let formRuns = 0;
    const effectInstance = effect(
      () => {
        keep(isFormValid.value);
        formRuns++;
      },
      { ...benchEffectOptions, sync: true }
    );

    try {
      await bench.compare(
        bench('[Batch] form reset (20 fields)', () => {
          const nextVal = formFields[0]?.value === '' ? 'initial' : '';
          batch(() => {
            for (const f of formFields) f.value = nextVal;
          });
          keep(formRuns);
        }),
        bench('[Manual] form reset (20 fields)', () => {
          const nextVal = formFields[0]?.value === '' ? 'initial' : '';
          for (const f of formFields) f.value = nextVal;
          keep(formRuns);
        }),
        macroBenchOptions
      );
    } finally {
      effectInstance.dispose();
    }
  });
});

describe('Stability: Component Churn & Memory', () => {
  test('component lifecycle', async ({ bench }) => {
    await bench('heavy component lifecycle (mount → update → unmount)', () => {
      const createComponent = (id: number) => {
        const state = atom({ id, data: 'initial' });
        const derived = computed(() => `ID: ${state.value.id} - ${state.value.data.toUpperCase()}`);
        const stop = effect(() => {
          keep(derived.value);
        }, benchEffectOptions);
        return { state, stop };
      };

      const components = Array.from({ length: 10 }, (_, i) => createComponent(i));
      for (let i = 0; i < 10; i++) {
        const comp = components[i];
        if (comp) {
          comp.state.value = { id: i, data: 'updated' };
        }
      }
      for (const comp of components) {
        comp.stop.dispose();
      }

      keep(components.length);
    }).run(memoryBenchOptions);
  });
});

describe('Search-as-you-type (1000 items)', () => {
  test('search filter comparison', async ({ bench }) => {
    const corpus = generateSearchCorpus('large');
    let vanillaQuery = '';
    const queryAtom = atom('');
    const sharedSearchResults = computed(() =>
      corpus.filter((item) => item.includes(queryAtom.value))
    );
    const stopEffect = effect(() => keep(sharedSearchResults.value.length), benchEffectOptions);

    try {
      await bench.compare(
        bench('[Vanilla] filter 1000 items on query change', () => {
          vanillaQuery = vanillaQuery === '' ? 'item 5' : '';
          keep(corpus.filter((item) => item.includes(vanillaQuery)).length);
        }),
        bench('[Atom] filter 1000 items (Fresh Computed each time)', () => {
          queryAtom.value = queryAtom.value === '' ? 'item 5' : '';
          const searchResults = computed(() =>
            corpus.filter((item) => item.includes(queryAtom.value))
          );
          keep(searchResults.value.length);
        }),
        bench('[Atom] filter 1000 items (Cached/Subscription overhead)', () => {
          queryAtom.value = queryAtom.value === '' ? 'item 5' : '';
          keep(sharedSearchResults.value.length);
        }),
        macroBenchOptions
      );
    } finally {
      stopEffect.dispose();
    }
  });
});

describe('Shopping Cart Workflow', () => {
  test('shopping cart comparison', async ({ bench }) => {
    type CartItem = { id: number; name: string; price: number; qty: number };
    const PRODUCTS: CartItem[] = Array.from({ length: 20 }, (_, index) => ({
      id: index,
      name: `Product ${index}`,
      price: 10 + index * 5,
      qty: 0,
    }));

    function calculateSubtotal(cart: CartItem[]): number {
      return cart.reduce((sum, item) => sum + item.price * item.qty, 0);
    }

    let vanillaCart: CartItem[] = [];
    let vanillaCoupon = 0;
    const cartAtom = atom<CartItem[]>([]);
    const couponAtom = atom(0);
    const subtotalComputed = computed(() => calculateSubtotal(cartAtom.value));
    const totalComputed = computed(() => subtotalComputed.value * (1 - couponAtom.value));

    const stopEffect = effect(() => {
      keep(totalComputed.value);
    }, benchEffectOptions);

    try {
      await bench.compare(
        bench('[Vanilla] add items → apply coupon → total', () => {
          vanillaCart = PRODUCTS.slice(0, 10).map((product) => ({ ...product, qty: 2 }));
          vanillaCoupon = vanillaCoupon === 0 ? 0.1 : 0;
          keep(calculateSubtotal(vanillaCart) * (1 - vanillaCoupon));
        }),
        bench('[Atom] add items → apply coupon → total', () => {
          cartAtom.value = PRODUCTS.slice(0, 10).map((product) => ({ ...product, qty: 2 }));
          couponAtom.value = couponAtom.value === 0 ? 0.1 : 0;
          keep(totalComputed.value);
        }),
        macroBenchOptions
      );
    } finally {
      stopEffect.dispose();
    }
  });
});

describe('Dashboard KPI Pipeline (10 sources → 5 KPIs → 1 summary)', () => {
  test('dashboard KPI comparison', async ({ bench }) => {
    const vanillaSources: [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ] = [0, 100, 200, 300, 400, 500, 600, 700, 800, 900];

    const dataSources = Array.from({ length: 10 }, (_, i) => atom(i * 100));
    const [ds0, ds1, ds2, ds3, ds4, ds5, ds6, ds7, ds8, ds9] = dataSources as [
      (typeof dataSources)[number],
      (typeof dataSources)[number],
      (typeof dataSources)[number],
      (typeof dataSources)[number],
      (typeof dataSources)[number],
      (typeof dataSources)[number],
      (typeof dataSources)[number],
      (typeof dataSources)[number],
      (typeof dataSources)[number],
      (typeof dataSources)[number],
    ];

    const kpi1 = computed(() => (ds0.value + ds1.value) / 2);
    const kpi2 = computed(() => Math.max(ds2.value, ds3.value));
    const kpi3 = computed(() => ds4.value + ds5.value);
    const kpi4 = computed(() => ds6.value * ds7.value);
    const kpi5 = computed(() => ds8.value - ds9.value);
    const summary = computed(() => kpi1.value + kpi2.value + kpi3.value + kpi4.value + kpi5.value);

    const stopEffect = effect(() => {
      keep(summary.value);
    }, benchEffectOptions);

    try {
      await bench.compare(
        bench('[Vanilla] update source → recalc all KPIs', () => {
          vanillaSources[0] = (vanillaSources[0] + 1) % 10000;
          const [v0, v1, v2, v3, v4, v5, v6, v7, v8, v9] = vanillaSources;

          const k1 = (v0 + v1) / 2;
          const k2 = Math.max(v2, v3);
          const k3 = v4 + v5;
          const k4 = v6 * v7;
          const k5 = v8 - v9;
          keep(k1 + k2 + k3 + k4 + k5);
        }),
        bench('[Atom] update source → reactive KPI pipeline', () => {
          ds0.value = (ds0.value + 1) % 10000;
          keep(summary.value);
        }),
        macroBenchOptions
      );
    } finally {
      stopEffect.dispose();
    }
  });
});
