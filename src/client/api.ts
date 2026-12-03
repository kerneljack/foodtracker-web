import type { ExportScope, FoodItem, MealCategory, MealEntry, NutrientValues, Recipe, ScaledNutrientFact } from '../domain/index.ts';

// The small typed client for /api. Every call goes through `request`, which:
//  - sends and expects JSON, with the session cookie (same origin; the browser adds `Origin`);
//  - turns any failure into an `ApiError` with a message that is safe to show;
//  - on a 401 from a signed-in call, tells the app (see `setUnauthorizedHandler`) so it goes to login.

export class ApiError extends Error {
  /** HTTP status, or 0 when the server could not be reached at all. */
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface User {
  id: string;
  username: string;
}

let onUnauthorized: (() => void) | null = null;
/** The auth provider registers here, so a session that expired mid-use sends the person to login. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

interface RequestOptions {
  /** A call whose 401 is an expected answer (login, the first "who am I?"), not an expired session. */
  expect401?: boolean;
}

/** Sends a request and returns the response if it succeeded; any failure becomes an `ApiError`. */
async function send(method: string, path: string, body: string | undefined, options: RequestOptions): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body } : {}),
    });
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.');
  }

  if (response.status === 401 && !options.expect401) onUnauthorized?.();
  if (!response.ok) {
    let message = `Something went wrong (error ${response.status}). Try again.`;
    try {
      const parsed: unknown = await response.json();
      if (typeof parsed === 'object' && parsed !== null && 'error' in parsed && typeof parsed.error === 'string') message = parsed.error;
    } catch {
      // not JSON (a proxy's error page): keep the generic message
    }
    throw new ApiError(response.status, message);
  }
  return response;
}

async function request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  const response = await send(method, path, body !== undefined ? JSON.stringify(body) : undefined, options);
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError(response.status, 'The server sent an answer this app could not read.');
  }
}

/** What the food editor sends (the server chooses ids and dates; gramsPerCup is kept on update). */
export interface FoodInput {
  name: string;
  carbsPer100g: number;
  fatPer100g: number;
  proteinPer100g: number;
  fiberPer100g: number;
  nutrientFacts: { name: string; value: number; unit: string }[];
  /** The retail barcode of a food added from a barcode lookup: digits, null to clear, omitted to keep what is stored. */
  barcode?: string | null;
  /** The memo and typical weights of the food; sent on every save from the editor (null / [] clears). */
  note?: string | null;
  portions?: { label: string; grams: number }[];
}

export interface RecipeInput {
  name: string;
  /** The weight of the finished dish in grams: required. */
  cookedWeightGrams: number;
  /** How many equal servings the dish makes (optional). */
  servings: number | null;
  ingredients: { foodId: string; portionGrams: number }[];
}

/** What the entry editor sends: exactly one of foodId / recipeId. */
export interface EntryInput {
  date: number;
  portionGrams: number;
  notes: string | null;
  categoryId: string;
  foodId: string | null;
  recipeId: string | null;
  /** Recipe entries typed in servings: the number typed. The server then works the grams out from the recipe's serving weight. */
  enteredServings?: number | null;
}

/** One copy: the browser names the source day (an instant range), the categories and the target day's start. */
export interface CopyInput {
  sourceFrom: number;
  sourceTo: number;
  sourceCategoryId: string;
  targetCategoryId: string;
  targetDayStart: number;
}

export interface MergeCount {
  added: number;
  matched: number;
  matchedByName: number;
}
export interface MergeResult {
  categories: MergeCount;
  foods: MergeCount;
  recipes: MergeCount;
  entries: MergeCount;
}

/** A recipe as the API answers it: the domain Recipe plus the raw ingredients' weight, whether it still needs a cooked weight, and its "as made" totals. */
export interface RecipeView extends Recipe {
  /** What the ingredients weigh as listed (raw); NOT what a portion is a share of (that is `cookedWeightGrams`). */
  ingredientsWeightGrams: number;
  /** No cooked weight yet: it cannot be logged until one is set. */
  needsCookedWeight: boolean;
  /** One serving in grams, when the recipe has servings and a cooked weight. */
  servingGrams: number | null;
  totalNutrients: NutrientValues & { calories: number };
  totalNutrientFacts: ScaledNutrientFact[];
}

export const api = {
  /** Signs in. A wrong password is a 401 ApiError with the server's message. */
  login: (username: string, password: string) => request<{ user: User }>('POST', '/api/login', { username, password }, { expect401: true }).then((r) => r.user),
  logout: () => request<void>('POST', '/api/logout', {}, { expect401: true }),
  /** The signed-in user, or null when there is no valid session. */
  me: async (): Promise<User | null> => {
    try {
      return (await request<{ user: User }>('GET', '/api/me', undefined, { expect401: true })).user;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
  // A wrong CURRENT password is also a 401, so it must not log the person out; only "Not signed in." does.
  changePassword: (currentPassword: string, newPassword: string) =>
    request<void>('POST', '/api/me/password', { currentPassword, newPassword }, { expect401: true }).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401 && error.message === 'Not signed in.') onUnauthorized?.();
      throw error;
    }),
  /** Ends every session of this user except this one; answers how many were ended. */
  signOutOthers: () => request<{ signedOut: number }>('POST', '/api/me/sessions/sign-out-others', {}),

  /** Active (not archived) foods, sorted by name. */
  listFoods: () => request<{ foods: FoodItem[] }>('GET', '/api/foods').then((r) => r.foods),
  createFood: (input: FoodInput) => request<FoodItem>('POST', '/api/foods', input),
  updateFood: (id: string, input: FoodInput) => request<FoodItem>('PUT', `/api/foods/${id}`, input),
  archiveFood: (id: string) => request<void>('POST', `/api/foods/${id}/archive`, {}),

  listRecipes: () => request<{ recipes: RecipeView[] }>('GET', '/api/recipes').then((r) => r.recipes),
  createRecipe: (input: RecipeInput) => request<RecipeView>('POST', '/api/recipes', input),
  updateRecipe: (id: string, input: RecipeInput) => request<RecipeView>('PUT', `/api/recipes/${id}`, input),
  archiveRecipe: (id: string) => request<void>('POST', `/api/recipes/${id}/archive`, {}),

  listCategories: () => request<{ categories: MealCategory[] }>('GET', '/api/categories').then((r) => r.categories),

  /** Entries with `from <= date < to` (epoch ms), hydrated with their food or recipe and category. */
  listEntries: (from: number, to: number) => request<{ entries: MealEntry[] }>('GET', `/api/entries?from=${from}&to=${to}`).then((r) => r.entries),
  createEntry: (input: EntryInput) => request<MealEntry>('POST', '/api/entries', input),
  updateEntry: (id: string, input: EntryInput) => request<MealEntry>('PUT', `/api/entries/${id}`, input),
  /** Immediate and permanent: the one delete that has no confirmation. */
  deleteEntry: (id: string) => request<void>('DELETE', `/api/entries/${id}`),
  copyEntries: (input: CopyInput) => request<{ entries: MealEntry[] }>('POST', '/api/entries/copy', input).then((r) => r.entries),
  /** Find in Diary: the date (epoch ms) of the most recent entry whose food or recipe name contains `query`, or null. */
  findInDiary: (query: string) => request<{ date: number | null }>('GET', `/api/entries/search?q=${encodeURIComponent(query)}`).then((r) => r.date),

  createCategory: (name: string) => request<MealCategory>('POST', '/api/categories', { name }),
  /** Rename (custom categories only) and/or reorder. */
  updateCategory: (id: string, patch: { name?: string; sortOrder?: number }) => request<MealCategory>('PATCH', `/api/categories/${id}`, patch),
  /** Custom categories only; their entries move to "Other" first. */
  deleteCategory: (id: string) => request<void>('DELETE', `/api/categories/${id}`),

  /** The whole export file as text, with the file name the server suggests. */
  exportData: async (scope: ExportScope): Promise<{ text: string; filename: string }> => {
    const response = await send('GET', `/api/export?scope=${scope}`, undefined, {});
    const disposition = response.headers.get('Content-Disposition') ?? '';
    return { text: await response.text(), filename: /filename="([^"\\/]+)"/.exec(disposition)?.[1] ?? 'foodtracker-export.json' };
  },
  /** Replaces ALL of the user's data with the contents of an export file (sent as it is, unparsed). */
  /** Adds the file's data to the user's own and updates what already exists from the file; deletes nothing. */
  importMerge: (fileText: string) => send('POST', '/api/import/merge', fileText, {}).then((r) => r.json() as Promise<{ merged: MergeResult }>),
  /** How much the user has of each kind (for the replace-all warning). */
  dataSummary: () => request<{ categories: number; foods: number; recipes: number; entries: number }>('GET', '/api/data-summary'),
  /** Replace-all: DELETES everything the user has and puts the file's data in its place. */
  importData: (fileText: string) =>
    send('POST', '/api/import', fileText, {}).then((r) => r.json() as Promise<{ imported: { categories: number; foods: number; recipes: number; entries: number } }>),
};
