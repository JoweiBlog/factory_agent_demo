import Decimal from 'decimal.js';

export class CalculationError extends Error {}

const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const identifier = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const number = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

export function parseFormula(expression: string) {
  if (!expression.trim() || expression.length > 300) throw new CalculationError('公式长度必须为 1 至 300 个字符');
  const tokens = expression.match(/(?:\d+(?:\.\d+)?|\.\d+)|[\p{L}_][\p{L}\p{N}_]*|[^\s]/gu) ?? [];
  type Evaluate = (values: Record<string, string>) => Decimal;
  const variables = new Set<string>();
  let cursor = 0;

  function atom(): Evaluate {
    const token = tokens[cursor++];
    if (token === '+' || token === '-') {
      const value = atom();
      return token === '-' ? (inputs) => value(inputs).neg() : value;
    }
    if (token === '(') {
      const value = sum();
      if (tokens[cursor++] !== ')') throw new CalculationError('公式缺少右括号');
      return value;
    }
    if (token && number.test(token)) return () => new Money(token);
    if (token && identifier.test(token)) {
      variables.add(token);
      return (inputs) => {
        const value = Object.hasOwn(inputs, token) ? inputs[token] : undefined;
        if (typeof value !== 'string' || !/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) || value.length > 40) {
          throw new CalculationError('请输入有效参数：' + token);
        }
        return new Money(value);
      };
    }
    throw new CalculationError('公式仅支持变量、数字、括号和四则运算');
  }

  function product(): Evaluate {
    let left = atom();
    while (tokens[cursor] === '*' || tokens[cursor] === '/') {
      const lhs = left;
      const operator = tokens[cursor++];
      const rhs = atom();
      left = (inputs) => {
        const right = rhs(inputs);
        if (operator === '*') return lhs(inputs).times(right);
        if (right.isZero()) throw new CalculationError('除数不能为零');
        return lhs(inputs).div(right);
      };
    }
    return left;
  }

  function sum(): Evaluate {
    let left = product();
    while (tokens[cursor] === '+' || tokens[cursor] === '-') {
      const lhs = left;
      const operator = tokens[cursor++];
      const rhs = product();
      left = (inputs) => operator === '+' ? lhs(inputs).plus(rhs(inputs)) : lhs(inputs).minus(rhs(inputs));
    }
    return left;
  }

  const evaluate = sum();
  if (cursor !== tokens.length) throw new CalculationError('公式表达式无效');
  return {
    variables: [...variables],
    calculate(inputs: Record<string, string>) {
      const total = evaluate(inputs);
      const cents = total.times(100).toDecimalPlaces(0).toNumber();
      if (total.isNegative() || !Number.isSafeInteger(cents)) throw new CalculationError('报价金额超出允许范围');
      return cents;
    },
  };
}

export const defaultExpression = '(材料单价 * 用量 + 加工费) * (1 + 加价率)';
