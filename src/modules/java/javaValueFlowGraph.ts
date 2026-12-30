import { JAVA_VALUE_FLOW_MAX_POINTS } from "./javaValueFlowContract.ts";

export const javaValueFlowGraph = String.raw`
class JavaValueFlowGraph {
  static final class Failure extends RuntimeException {
    Failure(String reason) { super(reason); }
  }

  record Span(int start, int end) {
    boolean contains(int offset) { return start <= offset && offset <= end; }
  }
  record Point(String role, Span span) {}

  static final class Event {
    final Point point;
    final Element local;
    final List<Event> next = new ArrayList<>();
    final Set<Event> origins = new LinkedHashSet<>();
    final Set<Event> uses = new LinkedHashSet<>();
    boolean reachable;

    Event(Point point, Element local) {
      this.point = point;
      this.local = local;
    }

    boolean definesLocal() {
      return local != null && !point.role().equals("read");
    }
  }

  // Enforce both a graph size and a traversal budget before publishing results.
  private static final int MAX_EVENTS = 3000;
  private static final int MAX_REACHING_STEPS = 250000;
  private final List<Event> events = new ArrayList<>();
  final Event entry = add(null, null, List.of(), List.of());

  Event add(Point point, Element local, List<Event> previous, List<Event> inputs) {
    if (events.size() == MAX_EVENTS) throw new Failure("limit");
    var event = new Event(point, local);
    events.add(event);
    for (var predecessor : previous) predecessor.next.add(event);
    for (var input : inputs) link(input, event);
    return event;
  }

  static void connect(List<Event> previous, Event next) {
    for (var predecessor : previous) predecessor.next.add(next);
  }

  private static void link(Event origin, Event use) {
    origin.uses.add(use);
    use.origins.add(origin);
  }

  void resolve() {
    var pending = new ArrayDeque<Event>();
    pending.add(entry);
    while (!pending.isEmpty()) {
      var event = pending.remove();
      if (event.reachable) continue;
      event.reachable = true;
      pending.addAll(event.next);
    }

    // Propagate each definition along every successor until a write to the same
    // javac symbol kills it. Every definition reaches a read at most once.
    int steps = 0;
    for (var definition : events) {
      if (!definition.reachable || !definition.definesLocal()) continue;
      var visited = new HashSet<Event>();
      pending.addAll(definition.next);
      while (!pending.isEmpty()) {
        if (++steps > MAX_REACHING_STEPS) throw new Failure("limit");
        var event = pending.remove();
        if (!visited.add(event)) continue;
        if (event.local == definition.local) {
          if (event.definesLocal()) continue;
          link(definition, event);
        }
        pending.addAll(event.next);
      }
    }
  }

  void print(List<Event> targets, Span selection) {
    var reachable = targets.stream().filter(event -> event.reachable).toList();
    if (reachable.isEmpty()) throw new Failure("unreachable");
    var origins = trace(reachable, true);
    var uses = trace(reachable, false);
    System.out.printf("flow%n%d\t%d%n", selection.start(), selection.end());
    print("from", origins);
    print("to", uses);
  }

  private static List<Point> trace(List<Event> targets, boolean upstream) {
    Comparator<Point> order = Comparator.comparingInt((Point p) -> p.span().start())
        .thenComparingInt(p -> p.span().end()).thenComparing(Point::role);
    var points = new TreeSet<Point>(order);
    var visited = new HashSet<Event>();
    var pending = new ArrayDeque<Event>();
    visited.addAll(targets);
    for (var target : targets) pending.addAll(upstream ? target.origins : target.uses);
    while (!pending.isEmpty()) {
      var event = pending.remove();
      if (!event.reachable || !visited.add(event)) continue;
      if (event.point != null && points.add(event.point) && points.size() > ${JAVA_VALUE_FLOW_MAX_POINTS})
        throw new Failure("limit");
      pending.addAll(upstream ? event.origins : event.uses);
    }
    return new ArrayList<>(points);
  }

  private static void print(String direction, List<Point> points) {
    for (var point : points)
      System.out.printf("%s\t%s\t%d\t%d%n", direction, point.role(), point.span().start(), point.span().end());
  }
}
`;
