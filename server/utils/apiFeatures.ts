export class APIFeatures {
  public prismaQuery: any;
  private queryString: any;
  private allowedFields?: Set<string>;

  /**
   * @param allowedFields when given, only these fields can be filtered or
   * sorted on. Other query keys (like includeArchived) are ignored instead of
   * being passed to Prisma, which rejected them with a server error.
   */
  constructor(queryString: any, allowedFields?: string[]) {
    this.queryString = queryString;
    this.prismaQuery = {};
    this.allowedFields = allowedFields ? new Set(allowedFields) : undefined;
  }

  private isAllowed(field: string) {
    return !this.allowedFields || this.allowedFields.has(field);
  }

  filter() {
    const queryObj = { ...this.queryString };
    const excludeFields = ["page", "sort", "limit", "fields"];
    excludeFields.forEach((el) => delete queryObj[el]);

    // Advanced filtering
    let where: any = {};
    
    Object.keys(queryObj).forEach((key) => {
      if (!this.isAllowed(key)) return;
      const val = queryObj[key];
      
      if (typeof val === "object" && val !== null) {
        // Handle operators like gte, gt, lte, lt
        where[key] = {};
        Object.keys(val).forEach((op) => {
          const numVal = parseFloat(val[op]);
          where[key][op] = isNaN(numVal) ? val[op] : numVal;
        });
      } else {
        // Only treat whole numeric strings as numbers ("12" yes, "12-pack" no)
        const isNumeric = typeof val === "string" && /^-?\d+(\.\d+)?$/.test(val.trim());
        where[key] = isNumeric ? parseFloat(val) : val;
      }
    });

    this.prismaQuery.where = where;
    return this;
  }

  sort() {
    if (this.queryString.sort && typeof this.queryString.sort === "string") {
      const sortBy = this.queryString.sort
        .split(",")
        .map((el: string) => {
          const order = el.startsWith("-") ? "desc" : "asc";
          const field = el.startsWith("-") ? el.substring(1) : el;
          return { field, order };
        })
        .filter(({ field }: { field: string }) => field && this.isAllowed(field))
        .map(({ field, order }: { field: string; order: string }) => ({ [field]: order }));
      this.prismaQuery.orderBy = sortBy.length > 0 ? sortBy : { createdAt: "desc" };
    } else {
      this.prismaQuery.orderBy = { createdAt: "desc" };
    }
    return this;
  }

  limitFields() {
    if (this.queryString.fields) {
      const fields: any = {};
      this.queryString.fields.split(",").forEach((el: string) => {
        fields[el] = true;
      });
      this.prismaQuery.select = fields;
    }
    return this;
  }

  paginate() {
    const page = Math.max(parseInt(this.queryString.page) || 1, 1);
    // Cap page size so one request can't pull the whole catalogue
    const limit = Math.min(Math.max(parseInt(this.queryString.limit) || 100, 1), 200);
    const skip = (page - 1) * limit;

    this.prismaQuery.skip = skip;
    this.prismaQuery.take = limit;

    return this;
  }
}
