const { DatabaseSync } = require('node:sqlite');

class SqliteCompatDatabase {
  constructor(filename, options = {}) {
    this._db = new DatabaseSync(filename, {
      allowBareNamedParameters: true,
      ...options,
    });
  }

  pragma(statement) {
    return this._db.exec(`PRAGMA ${statement}`);
  }

  exec(sql) {
    return this._db.exec(sql);
  }

  prepare(sql) {
    return this._db.prepare(sql);
  }

  transaction(fn) {
    return (...args) => {
      this._db.exec('BEGIN');
      try {
        const result = fn(...args);
        this._db.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          this._db.exec('ROLLBACK');
        } catch {
          // Ignore rollback errors if transaction already closed
        }
        throw error;
      }
    };
  }

  close() {
    return this._db.close();
  }
}

module.exports = SqliteCompatDatabase;
