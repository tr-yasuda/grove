export const controllerPath = "src/main/java/example/OrderController.java";
export const actionSourcePath = "src/main/java/example/OrderAction.java";
export const fxmlPath = "src/main/resources/order.fxml";

export const controllerSource = `package example;
import javafx.event.ActionEvent;
import javafx.fxml.FXML;

public class OrderController {
    String clicked = "";

    @FXML private void save(ActionEvent event) {
        clicked = "saved";
    }

    public void cancel() {
        clicked = "cancelled";
    }
}
`;

export const actionSource = `package example;
import javafx.event.ActionEvent;
import javafx.event.EventHandler;

public class OrderAction {
    private EventHandler<ActionEvent> onAction;

    public EventHandler<ActionEvent> getOnAction() {
        return onAction;
    }

    public void setOnAction(EventHandler<ActionEvent> handler) {
        onAction = handler;
    }
}
`;

export const fxmlSource = `<?xml version="1.0"?>
<?import example.OrderAction?>
<OrderAction
    xmlns:fx="http://javafx.com/fxml/1"
    fx:controller="example.OrderController"
    fx:id="orderButton"
    onAction="#save"/>
`;
